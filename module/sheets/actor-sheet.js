import { isElement, effectDurationLabel, isTemporaryEffect, effectChanges, effectChangeType, additiveEffectValue, EFFECT_PENALTY_KEY, LEGACY_EFFECT_PENALTY_KEY } from "../helpers/foundry-compat.js";
import { collectArmorEffectSources, buildBreakdownTooltip, buildRichTextTooltip, buildThresholdTooltips, collectAttributeEffectSources, collectDocumentEffectSources, collectSkillEffectSources, renderTooltipSections, NeuroshimaDice, NeuroshimaChoiceRouter } from "../helpers/rolls.js";
import { remainingArmorDurability, armorLocationProtects, modifyArmorDurability, armorLocationProtections, clampArmor, createLoadedMagazineFromWeapon, getEffectiveArmorRatings, getEffectiveArmorResistances, getEffectiveRadiationResistance, getRadiationResistanceSources, installMod, buildItemPreviewTooltip, collectTraitSnapshots, itemDataFromTraitSnapshot, traitSnapshotPreview } from "../helpers/item-helper.js";
import { advanceSpeciality } from "../helpers/xp.js";
import { beastActivities, CombatHelper } from "../helpers/combat-helper.js";
import { NEUROSHIMA } from "../config.js";
import { NeuroshimaItem } from "../documents/item.js";
import { NeuroshimaWeaponRollDialog } from "../apps/dialogs/weapon-roll-dialog.js";
import { AmmunitionLoadingDialog, RestDialog, AdvancementPlanner } from "../apps/dialogs/minor-dialogs.js";
import { NeuroshimaScriptRunner } from "../apps/neuroshima-script-engine.js";
import { getConditions } from "../apps/config/condition-config.js";
import { NeuroshimaGrenadeRollDialog } from "../apps/dialogs/grenade-roll-dialog.js";
import { NeuroshimaBaseActorSheet, usesLinkedActorData } from "./actor-sheet-base.js";
import { createUnarmedWeapon, getUnarmedDamageProfile } from "../combat/melee-system.js";
import {
  AmmunitionResolver,
  createAmmoSnapshot,
  getAmmoCategory,
  getMagazineAmmoCategory
} from "../combat/combat.js";


const CONTACT_TYPES = new Set(["character", "npc", "creature"]);

async function resolveVisibleContact(uuid) {
  const actor = await fromUuid(uuid).catch(() => null);
  return CONTACT_TYPES.has(actor?.type) && actor.testUserPermission(game.user, "LIMITED") ? actor : null;
}

/** Only the relationship belongs to the list owner. Check access before reading linked statistics. */
async function prepareReputationContact({ id, uuid, relationship }) {
  const actor = await resolveVisibleContact(uuid);
  if (!actor) {
    return {
      id, uuid, relationship, name: game.i18n.localize("NEUROSHIMA.Reputation.ContactUnavailable"),
      img: "icons/svg/mystery-man.svg", showHP: false
    };
  }
  const texture = actor.token?.texture?.src || actor.prototypeToken?.texture?.src;
  const img = texture && !texture.includes("*") ? texture : actor.img || "icons/svg/mystery-man.svg";
  const row = { id, uuid, relationship, canOpen: true, name: actor.name, img, isVideo: /\.(webm|mp4|m4v|ogv)(?:[?#]|$)/i.test(img) };
  if (!actor.testUserPermission(game.user, "OBSERVER")) return row;

  const damage = actor.system.combat?.totalDamagePoints ?? 0;
  const maxHP = actor.type === "creature"
    ? actor.getFlag("neuroshima", "creatureMaxHP") || actor.system.combat?.maxHP || 27
    : actor.system.hp?.max || 27;
  const percent = Math.min(100, Math.max(0, (maxHP - damage) / maxHP * 100));
  const system = actor.system;
  const attributes = Object.entries(NEUROSHIMA.attributes).map(([key, attr]) => ({
    abbr: game.i18n.localize(attr.abbr),
    label: game.i18n.localize(attr.label),
    value: system.attributeTotals?.[key] ?? system.attributes?.[key] ?? 0
  }));
  const topSkills = Object.entries(system.skills ?? {})
    .map(([key, skill]) => ({ key, value: Number(system.skillTotals?.[key] ?? skill.value) }))
    .filter(skill => skill.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 3)
    .map(({ key, value }) => ({
      value,
      label: system.skills[key].label?.trim() || game.i18n.localize(`NEUROSHIMA.Skills.${key}`)
    }));
  return { ...row, showHP: true, damage, maxHP, percent, attributes, topSkills };
}

/** Actor sheet for Neuroshima 1.5 using ApplicationV2. */
export class NeuroshimaActorSheet extends NeuroshimaBaseActorSheet {
  /** @override */
  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["neuroshima", "sheet", "actor"],
    position: {
      width: 750,
      height: 850
    },
    window: {
      title: "NEUROSHIMA.Sheet.ActorTitle",
      resizable: true,

    },
    // In AppV2, scrollable works the same way — an array of CSS selectors
    renderConfig: {
      scrollable: [".skill-table",".inventory",".combat"]
    },
    form: {
      submitOnChange: true,
      submitOnClose: true,
      submitOnUnfocus: true
    },
    forms: {
      standard: {
        elements: {
          "system.notes": {
            editor: {
              engine: "prosemirror",
              collaborative: false
            }
          }
        }
      }
    },
    actions: {
      editImage: this.prototype._onEditImage,
      rollAttribute: this.prototype._onRollAttribute, 
      rollSkill: this.prototype._onRollSkill,
      openAdvancementPlanner() {
        if (this.document.type !== "character" || !this.document.isOwner) return;
        this._advancementPlanner ??= new AdvancementPlanner(this.document);
        if (this._advancementPlanner.rendered) {
          this._advancementPlanner.bringToFront();
          return this._advancementPlanner.maximize();
        }
        return this._advancementPlanner.render({ force: true, focus: true });
      },
      createItem: this.prototype._onCreateItem,
      editItem: this.prototype._onEditItem,
      deleteItem: this.prototype._onDeleteItem,
      toggleEquipped: this.prototype._onToggleEquipped,
      adjustQuantity: this.prototype._onAdjustQuantity,
      modifyDurability: this.prototype._onModifyDurability,
      modifyAP: this.prototype._onModifyAP,
      toggleHealing: this.prototype._onToggleHealing,
      toggleActive: this.prototype._onToggleActive,
      configureHP: this.prototype._onConfigureHP,
      rollWeapon: this.prototype._onRollWeapon,
      rollGrenade: this.prototype._onRollGrenade,
      rollUnarmedMelee: this.prototype._onRollUnarmedMelee,
      rollMeleeInitiative: this.prototype._onRollMeleeInitiative,
      respondToOpposed: this.prototype._onRespondToOpposed,
      dismissOpposed: this.prototype._onDismissOpposed,
      openMeleeSession: async function(_event, target) {
        const session = await game.neuroshima.melee.get(target.closest("[data-session-id]")?.dataset.sessionId);
        if (session) game.neuroshima.melee.openMessage(session);
      },
      cancelMeleeSession: async function(event, target) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        const sessionId = target.dataset.sessionId
          ?? target.closest("[data-session-id]")?.dataset.sessionId;

        try {
          const session = sessionId
            ? await game.neuroshima.melee.get(sessionId)
            : null;

          // A missing session means that this is only a stale projection. In
          // both cases the sheet must be refreshed explicitly: ApplicationV2
          // actor sheets are not guaranteed to be present in `ui.windows`.
          if (session) {
            await game.neuroshima.melee.dispatch({
              type: "endSession", side: null, payload: { reason: "cancelled" },
              sessionId: session.id, messageId: session.messageId,
              expectedRevision: session.revision, commandId: foundry.utils.randomID()
            });
          }

          await this.render({ force: true });
        } catch (error) {
          ui.notifications.error(error.message);
          console.error("Neuroshima | Failed to dismiss melee session", error);
        }
      },
      unloadMagazine: this.prototype._onUnloadMagazine,
      showPatientCard: this.prototype._onShowPatientCard,
      requestHealing: this.prototype._onRequestHealing,
      rest: this.prototype._onRest,
      createEffect: this.prototype._onCreateEffect,
      editEffect: this.prototype._onEditEffect,
      deleteEffect: this.prototype._onDeleteEffect,
      toggleEffect: this.prototype._onToggleEffect,
      openSource: this.prototype._onOpenSource,
      invokeItemScript: this.prototype._onInvokeItemScript,
      invokeEffectScript: this.prototype._onInvokeEffectScript,
      toggleCondition: this.prototype._onToggleCondition,
      adjustConditionValue: this.prototype._onAdjustConditionValue,
      revertXpEntry: this.prototype._onRevertXpEntry,
      toggleKnowledgeEdit: this.prototype._onToggleKnowledgeEdit,
      toggleSummary: this.prototype._onToggleSummary,
      itemContextMenu: this.prototype._onItemContextMenu,
      postItemToChat: this.prototype._onPostItemToChat,
      toggleJammed: this.prototype._onToggleJammed,
      consolidateMoney: this.prototype._onConsolidateMoney,
      adjustFame: this.prototype._onAdjustFame,
      rollReputation: this.prototype._onRollReputation,
      rollReputationItem: this.prototype._onRollReputationItem,
      sortReputationItems: this.prototype._onSortReputationItems,
      openReputationContact: this.prototype._onOpenReputationContact,
      removeReputationContact: this.prototype._onRemoveReputationContact,
      adjustDiseaseState: this.prototype._onAdjustDiseaseState,
      adjustTransientPenalty: this.prototype._onAdjustTransientPenalty,
      toggleGearCategory: NeuroshimaBaseActorSheet.prototype._onToggleGearCategory,
      takeFromContainer: this.prototype._onTakeFromContainer
    },
    dragDrop: [
      { dragSelector: ".item[data-item-id]", dropSelector: "form" },
      { dragSelector: ".effect-row[data-effect-id]:not([data-item-id])", dropSelector: "form" }
    ]
  };

  /** @override */
  static TABS = {
    primary: {
      tabs: [
        { id: "attributes", group: "primary", label: "NEUROSHIMA.Tabs.Attributes" },
        { id: "tricks", group: "primary", label: "NEUROSHIMA.Tabs.Tricks" },
        { id: "combat", group: "primary", label: "NEUROSHIMA.Tabs.Combat" },
        { id: "inventory", group: "primary", label: "NEUROSHIMA.Tabs.Inventory" },
        { id: "effects", group: "primary", label: "NEUROSHIMA.Tabs.Effects" },
        { id: "reputation", group: "primary", label: "NEUROSHIMA.Tabs.Reputation" },
        { id: "notes", group: "primary", label: "NEUROSHIMA.Tabs.Notes" }
      ],
      initial: "attributes"
    }
  };

  /** @override */
  static PARTS = {
    header: { template: "systems/neuroshima/templates/actors/actor/parts/actor-header.hbs" },
    tabs: { template: "templates/generic/tab-navigation.hbs" },
    attributes: { template: "systems/neuroshima/templates/actors/actor/parts/actor-attributes.hbs", scrollable: [""] },
    skills: { template: "systems/neuroshima/templates/actors/actor/parts/actor-skills.hbs", scrollable: [".skill-table"] },
    tricks: { template: "systems/neuroshima/templates/actors/actor/parts/actor-tricks.hbs" },
    combat: { template: "systems/neuroshima/templates/actors/actor/parts/actor-combat.hbs",  scrollable: [""] },
    combatPaperDoll: { template: "systems/neuroshima/templates/actors/actor/parts/wounds-paper-doll-partial.hbs" ,  scrollable: [".paper-doll-scrollable"]},
    combatWoundsList: { template: "systems/neuroshima/templates/actors/actor/parts/wounds-list-partial.hbs" ,  scrollable: [".wounds-list-container"]},
    inventory: { template: "systems/neuroshima/templates/actors/actor/parts/actor-inventory.hbs", scrollable: [""]},
    effects: { template: "systems/neuroshima/templates/actors/parts/actor-effects.hbs", scrollable: [""] },
    reputation: { template: "systems/neuroshima/templates/actors/actor/parts/actor-reputation.hbs", scrollable: [""] },
    notes: { template: "systems/neuroshima/templates/actors/actor/parts/actor-notes.hbs", scrollable: [""] }
  };

  /** @inheritdoc */
  constructor(options={}) {
    super(options);
    this._isRolling = false;
    this._selectedWoundLocation = undefined;
  }

  /** @override */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const actor = this.document;
    const system = actor.system;

    context.actor = actor;
    context.system = system;
    context.config = NEUROSHIMA;
    context.tabs = this._getTabs();
    context.enableEncumbrance = game.settings.get("neuroshima", "enableEncumbrance");

    // Prepare Attributes
    context.attributeList = NEUROSHIMA.attributes;
    context.difficulties = NEUROSHIMA.difficulties;
    context.thresholdTooltips = buildThresholdTooltips(context);
    context.effectTooltips = this._buildEffectTooltips(actor);

    // Prepare Skills
    context.skillGroups = this._prepareSkillGroups();

    // Map owner and editable for templates
    context.owner = this.document.isOwner;
    context.editable = this.isEditable;
    context.isGM = game.user.isGM;
    context.isCharacter = actor.type === "character";

    this._applyPermissionRestrictions(context);

    // Organize Items - Sort by 'sort' property to allow manual reordering
    const items = actor.items.contents.sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const actorRollData = actor.getRollData();
    const itemDescriptionEntries = await Promise.all(items.map(async item => {
      const rollData = {
        ...item.getRollData(),
        actor: actorRollData
      };
      const description = await foundry.applications.ux.TextEditor.enrichHTML(
        item.system.description || "",
        {
          async: true,
          secrets: item.isOwner,
          rollData,
          relativeTo: item
        }
      );
      return [item.id, description];
    }));
    context.itemDescriptions = Object.fromEntries(itemDescriptionEntries);
    context.itemPreviewTooltips = Object.fromEntries(items.map(item => [
      item.id,
      buildItemPreviewTooltip(
        item.img,
        item.name,
        item.system.weight,
        item.system.cost,
        context.itemDescriptions[item.id]
      )
    ]));
    const containerChildIds = new Set(
      items.filter(i => i.getFlag("neuroshima", "containerId")).map(i => i.id)
    );
    const modChildIds = new Set(
      items.filter(i => i.getFlag("neuroshima", "modParentId")).map(i => i.id)
    );
    const topItems = items.filter(i => !containerChildIds.has(i.id) && !modChildIds.has(i.id));
    const moneyItems = topItems.filter(i => i.type === "money").sort((a, b) => b.system.coinValue - a.system.coinValue);
    context.inventory = {
      containers: items.filter(i => i.type === "container").map(c => {
        const cnt = items.filter(i => i.getFlag("neuroshima", "containerId") === c.id).length;
        const max = c.system.maxItems || 0;
        c.fillPct = max > 0 ? Math.min(100, Math.round(cnt / max * 100)) : 0;
        c.itemCount = cnt;
        return c;
      }),
      weaponsMelee: topItems.filter(i => i.type === "weapon" && i.system.weaponType === "melee"),
      weaponsRanged: topItems.filter(i => i.type === "weapon" && ["ranged", "launcher"].includes(i.system.weaponType)),
      weaponsThrown: topItems.filter(i => i.type === "weapon" && i.system.weaponType === "thrown"),
      grenades: topItems.filter(i => i.type === "grenade"),
      armor: topItems.filter(i => i.type === "armor"),
      gear: topItems.filter(i => i.type === "gear"),
      hasWearableGear: topItems.some(i => i.type === "gear" && i.isEquippable),
      ammo: topItems.filter(i => i.type === "ammo"),
      magazines: topItems.filter(i => i.type === "magazine").map(m => {
          m.contentsReversed = [...(m.system.contents || [])].reverse();
          return m;
      }),
      money: moneyItems,
      weaponMods: topItems.filter(i => i.type === "weapon-mod"),
      armorMods:  topItems.filter(i => i.type === "armor-mod")
    };
    this._prepareGearGroups(context.inventory);

    const armorEffectiveResistances = {};
    for (const armorItem of context.inventory.armor) {
      const effRes = getEffectiveArmorResistances(armorItem);
      const rows = Object.entries(effRes).map(([category, locs]) => ({
        category,
        categoryLabel: game.i18n.localize(NEUROSHIMA.damageCategories[category]?.label ?? category),
        head:     clampArmor(actor, locs.head ?? 0, category),
        torso:    clampArmor(actor, locs.torso ?? 0, category),
        leftArm:  clampArmor(actor, locs.leftArm ?? 0, category),
        rightArm: clampArmor(actor, locs.rightArm ?? 0, category),
        leftLeg:  clampArmor(actor, locs.leftLeg ?? 0, category),
        rightLeg: clampArmor(actor, locs.rightLeg ?? 0, category)
      }));
      armorEffectiveResistances[armorItem.id] = rows.length > 0 ? rows : null;
    }
    context.armorEffectiveResistances = armorEffectiveResistances;

    const attachedModsByItemId = {};
    for (const modItem of actor.items) {
      if (!["weapon-mod", "armor-mod"].includes(modItem.type)) continue;
      const parentId = modItem.getFlag("neuroshima", "modParentId");
      if (!parentId) continue;
      const parentItem = actor.items.get(parentId);
      if (!parentItem) continue;
      const modState = parentItem.system?.mods?.[modItem.id];
      if (!modState?.attached) continue;
      if (!attachedModsByItemId[parentId]) attachedModsByItemId[parentId] = [];
      const effectText = modItem.system?.effectText ?? "";
      attachedModsByItemId[parentId].push({
        name: modItem.name,
        effectText,
        tooltipHtml: buildRichTextTooltip({ title: modItem.name, html: effectText })
      });
    }
    context.attachedModsByItemId = attachedModsByItemId;
    context.effectiveRadiationResistance = getEffectiveRadiationResistance(actor);
    const radSources = getRadiationResistanceSources(actor);
    context.radResistTooltip = buildBreakdownTooltip({
      title: "NEUROSHIMA.RadiationResistance",
      sources: radSources,
      totalLabel: "NEUROSHIMA.Roll.Total",
      totalValue: context.effectiveRadiationResistance
    }) || null;

    const totalBaseUnits = moneyItems.reduce((sum, i) => sum + (i.system.quantity * i.system.coinValue), 0);
    const moneyDenominations = [];
    let remaining = totalBaseUnits;
    for (const item of moneyItems) {
        const count = Math.floor(remaining / item.system.coinValue);
        moneyDenominations.push({ name: item.name, count, coinValue: item.system.coinValue, id: item.id });
        remaining -= count * item.system.coinValue;
    }
    context.moneyData = {
        totalBaseUnits,
        totalBaseUnitsFormatted: totalBaseUnits.toLocaleString("pl-PL"),
        denominations: moneyDenominations,
        hasAny: moneyItems.length > 0
    };
    context.currencyDisplayName = game.settings.get("neuroshima", "currencyNameLabel") || "Gamble";
    context.specialities = ["character", "npc"].includes(actor.type) ? items.filter(i => i.type === "speciality") : [];
    context.specialityLevels = Object.fromEntries(context.specialities.map(item => [item.id, {
      base: item._source?.system?.value ?? item.system.value,
      total: Math.max(0, Math.trunc(Number(item.system.value) || 0))
    }]));
    context.tricks = items.filter(i => i.type === "trick");
    context.traits = items.filter(i => i.type === "trait");

    const traitSourceMap = {};
    for (const t of context.traits) {
      const src = t.getFlag?.("neuroshima", "traitSource");
      if (src) traitSourceMap[t.id] = src;
    }
    context.traitSourceMap = traitSourceMap;

    context.wounds = items.filter(i => i.type === "wound");
    context.itemManualScripts = this._prepareItemManualScripts(actor);
    context.background = await this._prepareBackground(actor);

    const totalArmorPenalty = system.combat.totalArmorPenalty || 0;
    const totalWoundPenalty = system.combat.totalWoundPenalty || 0;
    const totalDiseasePenalty = actor.items
      .filter(i => i.type === "disease" && (i.system.diseaseType ?? "chronic") === "transient")
      .reduce((sum, i) => sum + (Number(i.system.transientPenalty) || 0), 0);
    const totalEffectPenalty = Number(system.combat.effectPenalty ?? 0) || 0;
    const effectPenaltySourceMap = collectDocumentEffectSources(
      actor,
      [EFFECT_PENALTY_KEY, LEGACY_EFFECT_PENALTY_KEY]
    );
    const effectPenaltySources = [
      ...(effectPenaltySourceMap[EFFECT_PENALTY_KEY] ?? []),
      ...(effectPenaltySourceMap[LEGACY_EFFECT_PENALTY_KEY] ?? [])
    ];
    const totalCombatPenalty = totalArmorPenalty + totalWoundPenalty
      + totalDiseasePenalty + totalEffectPenalty;

    const penaltyRows = [
      { label: "NEUROSHIMA.Roll.Armor", value: totalArmorPenalty },
      { label: "NEUROSHIMA.Roll.Wounds", value: totalWoundPenalty },
      { label: "NEUROSHIMA.Roll.Disease", value: totalDiseasePenalty }
    ]
      .filter(row => row.value)
      .map(row => ({ ...row, suffix: "%", state: "penalty" }));
    const penaltyTooltip = renderTooltipSections([
      {
        title: "NEUROSHIMA.Wound.TotalPenalty",
        rows: penaltyRows.length
          ? penaltyRows
          : [{ label: "NEUROSHIMA.Wound.TotalPenaltyAbbr", value: 0, suffix: "%" }]
      },
      ...(totalEffectPenalty !== 0 || effectPenaltySources.length ? [{
        title: "NEUROSHIMA.Roll.Effects",
        rows: [
          ...effectPenaltySources.map(source => ({
            label: source.label,
            value: source.value,
            signed: source.signed,
            suffix: "%",
            state: Number(source.value) > 0 ? "penalty"
              : Number(source.value) < 0 ? "bonus" : null
          })),
          {
            label: "NEUROSHIMA.Roll.Total",
            value: totalEffectPenalty,
            suffix: "%",
            emphasis: true,
            state: totalEffectPenalty > 0 ? "penalty"
              : totalEffectPenalty < 0 ? "bonus" : null
          }
        ]
      }] : []),
      {
        kind: "threshold",
        rows: [{
          label: "NEUROSHIMA.Roll.Total",
          value: totalCombatPenalty,
          suffix: "%",
          emphasis: true,
          state: totalCombatPenalty > 0 ? "penalty" : null
        }]
      }
    ]);

    const healingRate = system.healingRate || 5;
    
    // Get patient card version for healing panel
    const patientCardVersion = game.settings.get("neuroshima", "patientCardVersion");
    
    // Load saved wound location from actor flags, default to torso
    // Only load from flags on first init or if explicitly unset (allows renderPartial to preserve state)
    if (this._selectedWoundLocation === undefined) {
      this._selectedWoundLocation = actor.getFlag("neuroshima", "selectedWoundLocation") || null;
    }
    
    game.neuroshima?.log("_prepareContext selectedWoundLocation", { 
      value: this._selectedWoundLocation,
      type: typeof this._selectedWoundLocation
    });
    
    // Prepare patient data for extended healing panel
    // BUILD DATA ALWAYS - needed for extended wounds display
    let patientData = CombatHelper.generatePatientCard(actor);
    let locationsMap = {};
    let woundsByLocation = {};
    
    // Create wounds organized by location for extended wounds editing
    for (const location of patientData.locations) {
      locationsMap[location.key] = location;
      location.wounds = location.wounds
        .map(woundData => {
          const woundItem = actor.items.get(woundData.id);
          if (!woundItem) return null;
          return {
            ...woundData,
            uuid: woundItem.uuid,
            img: woundItem.img,
            system: woundItem.system,
            damageType: woundItem.system.damageType || "D",
            penalty: woundItem.system.penalty || 0,
            isHealing: woundItem.system.isHealing || false,
            hadFirstAid: woundItem.system.hadFirstAid || false,
            healingAttempts: woundItem.system.healingAttempts || 0,
            failedFirstAidAttempts: woundItem.system.failedFirstAidAttempts || 0,
            failedTreatmentAttempts: woundItem.system.failedTreatmentAttempts || 0,
            firstAidHealingApplied: woundItem.system.firstAidHealingApplied || 0,
            originalPenalty: woundItem.system.originalPenalty ?? null,
            estimatedHealingDays: Math.ceil((woundItem.system.penalty || 0) / 5)
          };
        })
        .filter(w => w !== null);
      woundsByLocation[location.key] = location.wounds;
    }
    
    // IMPORTANT: Filter patientData.locations to only include the selected location
    // This ensures the template loop only iterates over the active location
    const selectedLocation = patientData.locations.find(loc => loc.key === this._selectedWoundLocation);
    let locationsForTemplate = selectedLocation ? [selectedLocation] : patientData.locations.slice(0, 1);
    
    // Safety check: ensure locationsForTemplate is not empty
    if (locationsForTemplate.length === 0 && patientData.locations.length > 0) {
      locationsForTemplate = [patientData.locations[0]];
      game.neuroshima?.log("WARNING: locationsForTemplate was empty, using first location as fallback");
    }

    const selectedLocationLabel = locationsForTemplate[0]?.label || "";
    
    game.neuroshima?.log("Filtering locations for template", {
      selectedLocationKey: this._selectedWoundLocation,
      foundSelectedLocation: !!selectedLocation,
      locationsForTemplateCount: locationsForTemplate.length,
      allLocationsCount: patientData.locations.length,
      selectedLocationLabel: selectedLocationLabel,
      selectedLocationKey2: locationsForTemplate[0]?.key || "none"
    });

    // Prepare Combat Tab Data
    const weapons = this._prepareCombatWeapons(items);
    const unjamMinRole = game.settings.get("neuroshima", "unjamMinRole") ?? 4;
    const canUnjam = game.user.isGM || game.user.role >= unjamMinRole;
    const unarmed = getUnarmedDamageProfile(actor);
    const unarmedTooltip = renderTooltipSections([
      {
        title: "NEUROSHIMA.Tooltip.WeaponSection",
        rows: [
          { label: "NEUROSHIMA.Tooltip.Damage", value: `${unarmed.damage1} / ${unarmed.damage2} / ${unarmed.damage3}` }
        ]
      }
    ]);
    context.combat = {
      armor: items.filter(i => i.type === "armor" && i.system.equipped),
      weapons: weapons,
      weaponsRanged: weapons.filter(w => ["ranged", "thrown", "launcher"].includes(w.type)),
      weaponsMelee: weapons.filter(w => w.type === "melee"),
      canUnjam,
      wounds: context.wounds,
      activeWounds: items.filter(i => i.type === "wound" && i.system.isActive),
      totalArmorPenalty: totalArmorPenalty,
      totalWoundPenalty: totalWoundPenalty,
      totalEffectPenalty,
      totalCombatPenalty: totalCombatPenalty,
      penaltyTooltip: penaltyTooltip,
      totalDamagePoints: system.combat.totalDamagePoints,
      meleeInitiative: system.combat.meleeInitiative || 0,
      unarmed: {
        ...unarmed,
        tooltip: unarmedTooltip
      },
      movement: system.movement ?? 2,
      movement2: (system.movement ?? 2) * 2,
      movement3: (system.movement ?? 2) * 3,
      currentHP: system.hp.value || 0,
      maxHP: system.hp.max || 27,
      healingRate: healingRate,
      healingDaysRequired: Math.ceil(totalWoundPenalty / healingRate),
      anatomicalArmor: this._prepareAnatomicalArmor(items.filter(i => i.type === "armor" && i.system.equipped), actor),
      patientCardVersion: patientCardVersion,
      patientData: { ...patientData, locations: patientData.locations }, 
      locationsMap: locationsMap,
      woundsByLocation: woundsByLocation,
      selectedWoundLocation: this._selectedWoundLocation,
      selectedLocationLabel: selectedLocationLabel,
      activeMeleeEncounter: actor.getFlag("neuroshima", "activeMeleeEncounter"),
      meleePendings: (() => {
        if (game.neuroshima?.melee?.enabled?.()) {
          return game.neuroshima.melee.list().filter(session => {
            if (session.status !== "active") return false;
            return Object.values(session.participants ?? {}).some(participant =>
              participant.actorUuid === actor.uuid || participant.tokenUuid === actor.token?.uuid
            );
          }).sort((left, right) => Number(right.updatedAt ?? right.createdAt ?? 0) - Number(left.updatedAt ?? left.createdAt ?? 0))
          .slice(0, 1).map(session => {
            const matchesAttacker = session.participants.attacker.actorUuid === actor.uuid ||
              session.participants.attacker.tokenUuid === actor.token?.uuid;
            const perspective = matchesAttacker ? session.participants.attacker : session.participants.defender;
            const opponent = matchesAttacker ? session.participants.defender : session.participants.attacker;
            return {
            id: session.id,
            sessionId: session.id,
            isMeleeSession: true,
            attackerName: session.participants.attacker.name,
            defenderName: session.participants.defender.name,
            perspectiveName: perspective.name,
            perspectiveImg: perspective.img,
            opponentName: opponent.name,
            opponentImg: opponent.img,
            segment: Number(session.exchange?.currentSegment ?? 0) + 1,
            initiativeName: Object.values(session.participants).find(participant =>
              participant.actorUuid === session.initiative.ownerId || participant.tokenUuid === session.initiative.ownerId
            )?.name ?? "?",
            waitingText: session.phase === "awaitingDefenderRoll"
              ? `Oczekuje na obronę: ${session.participants.defender.name}`
              : session.phase === "response"
                ? "Oczekuje na odpowiedź"
                : session.phase === "declaration"
                  ? "Oczekuje na deklarację"
                  : "Rozstrzyganie",
            matchesAttacker,
            matchesDefender: session.participants.defender.actorUuid === actor.uuid ||
              session.participants.defender.tokenUuid === actor.token?.uuid
          };
          });
        }
        // Primary: read from combat flag
        // Also cross-check the chat message status: if the message is already "resolved"
        // or "cancelled" the pending must not show even if the combat flag hasn't been
        // cleaned up yet (socket propagation delay on non-GM clients).
        const fromCombat = Object.values(game.combat?.getFlag("neuroshima", "meleePendings") || {})
          .filter(p => {
            if (!p.active) return false;
            if (p.opposedChatMessageId) {
              const msg = game.messages.get(p.opposedChatMessageId);
              const chatData = msg?.getFlag("neuroshima", "opposedChat");
              if (chatData?.status && !["pending", "awaitingDefender"].includes(chatData.status)) return false;
              if (!chatData) {
                const hailData = msg?.getFlag("neuroshima", "hailCard");
                if (hailData?.status && hailData.status !== "pending") return false;
              }
            }
            return true;
          })
          .map(p => {
            const matchesDefender = game.neuroshima.NeuroshimaMeleeCombat.isSameActor(p.defenderId, actor.uuid);
            const matchesAttacker = game.neuroshima.NeuroshimaMeleeCombat.isSameActor(p.attackerId, actor.uuid);
            return { ...p, matchesDefender, matchesAttacker };
          })
          .filter(p => p.matchesDefender || p.matchesAttacker);

        // Fallback: if this actor has an oppose flag set but no combat-tracker entry was found,
        // build a synthetic pending so the tab still shows the pending card.
        const opposeFlag = actor.getFlag("neuroshima", "oppose");
        if (opposeFlag?.messageId && !fromCombat.some(p => p.matchesDefender)) {
          const msg = game.messages.get(opposeFlag.messageId);
          const data = msg?.getFlag("neuroshima", "opposedChat");
          const hailData = msg?.getFlag("neuroshima", "hailCard");
          if (["pending", "awaitingDefender"].includes(data?.status)) {
            const attackerDoc = fromUuidSync(data.attackerUuid);
            const attackerActor = attackerDoc?.actor ?? attackerDoc;
            fromCombat.push({
              id: data.defenderUuid,
              attackerId: data.attackerUuid,
              defenderId: data.defenderUuid,
              attackerName: attackerActor?.name ?? "?",
              defenderName: actor.name,
              mode: data.mode,
              opposedChatMessageId: opposeFlag.messageId,
              active: true,
              matchesDefender: true,
              matchesAttacker: false
            });
          } else if (hailData?.status === "pending") {
            const attackerDoc = fromUuidSync(hailData.attackerUuid);
            const attackerActor = attackerDoc?.actor ?? attackerDoc;
            fromCombat.push({
              id: hailData.defenderUuid,
              attackerId: hailData.attackerUuid,
              defenderId: hailData.defenderUuid,
              attackerName: attackerActor?.name ?? "?",
              defenderName: actor.name,
              mode: "hail",
              opposedChatMessageId: opposeFlag.messageId,
              active: true,
              matchesDefender: true,
              matchesAttacker: false
            });
          }
        }
        return fromCombat.slice(-1);
      })()
    };

    game.neuroshima?.log("_prepareContext meleePendings sync", {
      actorName: actor.name,
      myUuids: [actor.uuid, actor.token?.uuid].filter(Boolean),
      allPendings: game.combat?.getFlag("neuroshima", "meleePendings")
    });
    
    game.neuroshima?.log("_prepareContext context.combat.selectedWoundLocation", {
      value: context.combat.selectedWoundLocation,
      patientDataLocationsCount: context.combat.patientData?.locations?.length || 0,
      locations: context.combat.patientData?.locations?.map(l => ({ key: l.key, label: l.label })) || []
    });

    context.showReputationContacts = !context.isLimitedView && game.settings.get("neuroshima", "reputationShowContacts");
    if (!context.showReputationContacts) this.tabGroups.reputation = "overview";
    context.contactsActive = this.tabGroups.reputation === "contacts";
    if (context.showReputationContacts && (!options.parts || options.parts.includes("reputation"))) {
      context.contactListId = `${this.id}-relationships`;
      context.relationshipChoices = ["Acquaintance", "Friend", "LifelongFriend"]
        .map(key => game.i18n.localize(`NEUROSHIMA.Reputation.${key}`));
      context.reputationContacts = await Promise.all((system.reputationContacts ?? []).map(prepareReputationContact));
    }
    context.reputationItems = items.filter(i => i.type === "reputation");

    {
      const globalRelTable = game.settings.get("neuroshima", "reputationRelationTable") ?? [];
      const useColors = game.settings.get("neuroshima", "reputationUseColors") ?? false;
      const colorNames = game.settings.get("neuroshima", "reputationColorNames") ?? false;
      const showAsProgressBar = game.settings.get("neuroshima", "reputationShowAsProgressBar") ?? false;
      const repMin = game.settings.get("neuroshima", "reputationMin") ?? 0;
      const repMax = game.settings.get("neuroshima", "reputationMax") ?? 20;
      const reputationBonus = this.document.system?.reputationBonus ?? 0;
      const fameBonus = this.document.system?.fameBonus ?? 0;
      const actorEffectSources = collectDocumentEffectSources(this.document, [
        "system.reputationBonus",
        "system.fame",
        "system.fameBonus"
      ]);
      const repBonusSources = actorEffectSources["system.reputationBonus"];
      const fameSources = [
        ...actorEffectSources["system.fame"],
        ...actorEffectSources["system.fameBonus"]
      ];
      const additiveTotal = sources => sources
        .filter(source => source.signed !== false)
        .reduce((sum, source) => sum + Number(source.value ?? 0), 0);

      context.reputationBonus = reputationBonus;
      context.fameBonus = fameBonus;
      context.effectiveFame = (this.document.system?.fame ?? 0) + fameBonus;
      context.fameBonusTooltip = buildBreakdownTooltip({
        title: "NEUROSHIMA.Reputation.Fame",
        baseValue: context.effectiveFame - additiveTotal(fameSources),
        sources: fameSources,
        totalValue: context.effectiveFame
      }) || null;
      context.showRepAsProgressBar = showAsProgressBar;
      context.repMin = repMin;
      context.repMax = repMax;
      context.repSortAsc = this._repSortAsc ?? false;

      const _hexContrastColor = (hex) => {
        if (!hex || !hex.startsWith("#") || hex.length < 7) return "#f0f0f0";
        const r = parseInt(hex.slice(1, 3), 16);
        const g = parseInt(hex.slice(3, 5), 16);
        const b = parseInt(hex.slice(5, 7), 16);
        return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5 ? "#1a1a1a" : "#f0f0f0";
      };

      const _buildMarkers = (sortedTable, range) => {
        const markers = [];
        for (let i = 0; i < sortedTable.length - 1; i++) {
          const boundary = sortedTable[i].maxVal ?? 0;
          const pct = Math.round(Math.min(100, Math.max(0, ((boundary - repMin) / range) * 100)));
          markers.push({ pct, color: sortedTable[i + 1].color ?? null });
        }
        return markers;
      };

      const relMap = {};
      for (const item of context.reputationItems) {
        const baseVal = item.system?.value ?? 0;
        const effectiveVal = baseVal + reputationBonus;
        const itemSources = collectDocumentEffectSources(item, ["system.value"])["system.value"];
        const reputationSources = [...itemSources, ...repBonusSources];
        item.reputationEffectTooltip = buildBreakdownTooltip({
          title: item.name,
          baseValue: effectiveVal - additiveTotal(reputationSources),
          sources: reputationSources,
          totalValue: effectiveVal
        }) || null;
        const activeTable = (item.system?.overrideRelations && item.system?.relationTable?.length)
          ? item.system.relationTable
          : globalRelTable;
        const sorted = [...activeTable].sort((a, b) => (a.minVal ?? 0) - (b.minVal ?? 0));
        let rel = sorted.find(r => effectiveVal >= (r.minVal ?? 0) && effectiveVal <= (r.maxVal ?? 0));
        if (!rel && sorted.length) {
          if (effectiveVal < (sorted[0].minVal ?? 0)) rel = sorted[0];
          else rel = sorted[sorted.length - 1];
        }
        const range = Math.max(1, repMax - repMin);
        const pct = Math.round(Math.min(100, Math.max(0, ((effectiveVal - repMin) / range) * 100)));
        const markers = _buildMarkers(sorted, range);
        if (rel) {
          const color = rel.color ?? null;
          relMap[item.id] = {
            name: rel.name,
            color: useColors ? color : null,
            nameColor: colorNames ? color : null,
            progressPct: pct,
            progressColor: color,
            progressTextColor: _hexContrastColor(color),
            markers
          };
        } else {
          relMap[item.id] = { name: null, color: null, nameColor: null, progressPct: pct, progressColor: null, progressTextColor: "#f0f0f0", markers };
        }
        item.effectiveValue = effectiveVal;
      }
      context.reputationRelationMap = relMap;
    }

    // Prepare notes object
    context.notes = {
      raw: system.notes || "",
      enriched: await foundry.applications.ux.TextEditor.enrichHTML(system.notes || "", {
        async: true,
        secrets: this.document.isOwner,
        rollData: this.document.getRollData(),
        relativeTo: this.document
      }),
      xpLog: [...(system.xpLog ?? [])].reverse().map(e => ({
        ...e,
        costClass:    e.cost > 0 ? "xp-cost-spent" : (e.cost < 0 ? "xp-cost-gain" : "xp-cost-free"),
        costDisplay:  e.cost < 0 ? "+" + Math.abs(e.cost) : (e.cost > 0 ? "-" + e.cost : null)
      }))
    };

    // Prepare effects — collect from actor directly + all owned items
    const condDefs = getConditions();
    const condTypeMap = Object.fromEntries(condDefs.map(c => [c.key, c.type ?? "boolean"]));

    const isTemporary = isTemporaryEffect;
    const isConditionEffect = (e) => e.isCondition;

    const temporary    = [];
    const passive      = [];
    const disabled     = [];
    const statusEffects = [];
    const diseaseEffects = [];
    const modItemEffects = [];

    const pushEffect = (e, itemId, sourceName, sourceIcon, isItemEffect, isDiseaseItem = false, isModItem = false) => {
      const hasEnableScript = !!(e.getFlag?.("neuroshima", "enableScript"));
      const entry = {
        id: e.id,
        itemId: itemId ?? null,
        name: e.name,
        icon: e.img || "icons/svg/aura.svg",
        disabled: e.disabled,
        suppressed: hasEnableScript && e.isSuppressed,
        scriptControlled: hasEnableScript,
        sourceName,
        sourceIcon,
        durationLabel: effectDurationLabel(e),
        isItemEffect: !!isItemEffect,
        manualScripts: this._prepareEffectManualScripts(e, itemId ? actor.items.get(itemId) : null)
      };
      if (isDiseaseItem) {
        diseaseEffects.push(entry);
      } else if (isModItem) {
        modItemEffects.push(entry);
      } else if (isConditionEffect(e)) {
        const statusKey = [...(e.statuses ?? [])][0];
        entry.conditionType = condTypeMap[statusKey] ?? "boolean";
        statusEffects.push(entry);
      } else if (e.disabled) {
        disabled.push(entry);
      } else if (isTemporary(e)) {
        temporary.push(entry);
      } else {
        passive.push(entry);
      }
    };

    for (const e of actor.effects) {
      if (e.getFlag("neuroshima", "fromEquipTransfer")) {
        const originItem = e.origin ? actor.items.find(i => i.uuid === e.origin) : null;
        const sourceEffectId = e.getFlag("neuroshima", "sourceEffectId");
        const sourceEffect = originItem?.effects?.get?.(sourceEffectId)
          ?? originItem?.effects?.find?.(effect => effect.id === sourceEffectId)
          ?? null;
        // A mounted modification is represented by its host-item copy in the
        // dedicated "effects from modifications" section. Its actor mirror is
        // the runtime application of the same effect, not a second passive row.
        if (sourceEffect?.getFlag?.("neuroshima", "fromModId")) continue;
        const srcName = originItem?.name ?? actor.name;
        const srcIcon = originItem?.img  ?? actor.img ?? "icons/svg/mystery-man.svg";
        pushEffect(e, originItem?.id ?? null, srcName, srcIcon, !!originItem);
      } else {
        const sourceActor = e.sourceActor;
        const srcName = sourceActor?.name ?? actor.name;
        const srcIcon = sourceActor?.img  ?? actor.img ?? "icons/svg/mystery-man.svg";
        pushEffect(e, null, srcName, srcIcon, false);
      }
    }

    for (const item of actor.items) {
      const isDisease = item.type === "disease";
      for (const e of item.effects) {
        if (isDisease) {
          pushEffect(e, item.id, item.name, item.img || "icons/svg/item-bag.svg", true, true);
          continue;
        }
        const fromModId = e.getFlag?.("neuroshima", "fromModId");
        if (fromModId) {
          const modSnap = item.system?.mods?.[fromModId];
          if (modSnap?.attached) {
            pushEffect(e, item.id, item.name, item.img || "icons/svg/item-bag.svg", true, false, true);
          }
          continue;
        }
        if (item.type === "weapon-mod" || item.type === "armor-mod") continue;
        const docType      = e.getFlag?.("neuroshima", "documentType")  ?? "actor";
        const transferType = e.getFlag?.("neuroshima", "transferType")  ?? "owningDocument";
        const equipTransfer = e.getFlag?.("neuroshima", "equipTransfer") ?? false;
        if (docType !== "actor" || transferType !== "owningDocument") continue;
        if (equipTransfer) continue;
        pushEffect(e, item.id, item.name, item.img || "icons/svg/item-bag.svg", true);
      }
    }

    statusEffects.sort((a, b) => {
      const order = { boolean: 0, int: 1 };
      return (order[a.conditionType] ?? 0) - (order[b.conditionType] ?? 0);
    });

    const diseaseStateKeys = ["none", "firstSymptoms", "acute", "critical", "terminal"];
    const diseaseStateLbls = {
      none:          game.i18n.localize("NEUROSHIMA.Disease.State.None"),
      firstSymptoms: game.i18n.localize("NEUROSHIMA.Disease.State.FirstSymptoms"),
      acute:         game.i18n.localize("NEUROSHIMA.Disease.State.Acute"),
      critical:      game.i18n.localize("NEUROSHIMA.Disease.State.Critical"),
      terminal:      game.i18n.localize("NEUROSHIMA.Disease.State.Terminal")
    };
    const diseaseItems = actor.items
      .filter(i => i.type === "disease")
      .sort((a, b) => {
        const typeOrder = { chronic: 0, transient: 1 };
        return (typeOrder[a.system.diseaseType ?? "chronic"] ?? 0) - (typeOrder[b.system.diseaseType ?? "chronic"] ?? 0);
      })
      .map(item => {
        const currentState = item.system.currentState ?? "none";
        const stateIndex = diseaseStateKeys.indexOf(currentState);
        const filledCount = Math.max(0, stateIndex);
        const stateDots = [0, 1, 2, 3].map(i => ({ index: i, filled: i < filledCount }));
        const diseaseType = item.system.diseaseType ?? "chronic";
        const typeKey = diseaseType === "transient" ? "NEUROSHIMA.Disease.Type.TransientShort" : "NEUROSHIMA.Disease.Type.ChronicShort";
        return {
          id: item.id,
          name: item.name,
          img: item.img || "icons/svg/item-bag.svg",
          diseaseType,
          diseaseTypeShort: game.i18n.localize(typeKey),
          currentState,
          stateIndex,
          stateLabel: diseaseStateLbls[currentState] ?? currentState,
          transientPenalty: item.system.transientPenalty ?? 0,
          stateDots
        };
      });

    const chronicDiseaseItems   = diseaseItems.filter(d => d.diseaseType === "chronic");
    const transientDiseaseItems = diseaseItems.filter(d => d.diseaseType === "transient");

    context.effects = { temporary, passive, disabled, statusEffects, disease: diseaseEffects, modItem: modItemEffects };
    context.showModItemEffectsSection = modItemEffects.length > 0;
    context.diseaseItems = diseaseItems;
    context.chronicDiseaseItems   = chronicDiseaseItems;
    context.transientDiseaseItems = transientDiseaseItems;
    context.showDiseaseSection    = true;
    context.effectsAny = temporary.length > 0 || passive.length > 0 || disabled.length > 0 || statusEffects.length > 0 || diseaseEffects.length > 0 || diseaseItems.length > 0;

    // Split conditions into two groups rendered in separate panels:
    //   conditionStates       → general status effects (Stany)
    //   combatConditionStates → maneuver / berserker states shown in "Stany w Walce"
    const COMBAT_CONDITION_KEYS = new Set(["berserker", "maneuver-charge", "maneuver-fury", "maneuver-full-defense", "maneuver-pace"]);
    const allConditionStates = condDefs.map(c => {
      const isInt = c.type === "int";
      let active, value;
      if (isInt) {
        value  = actor.getConditionValue(c.key);
        active = value !== 0;
      } else {
        active = actor.statuses.has(c.key);
        value  = 0;
      }
      return {
        key:           c.key,
        name:          c.name,
        img:           c.img,
        type:          c.type,
        allowNegative: !!c.allowNegative,
        active,
        value
      };
    });
    context.conditionStates = allConditionStates
      .filter(c => !COMBAT_CONDITION_KEYS.has(c.key))
      .sort((a, b) => (a.type === "int" ? 1 : 0) - (b.type === "int" ? 1 : 0));
    context.combatConditionStates = allConditionStates
      .filter(c => COMBAT_CONDITION_KEYS.has(c.key))
      .sort((a, b) => (a.type === "int" ? 1 : 0) - (b.type === "int" ? 1 : 0));

    return context;
  }

  /** @override */
  _prepareSubmitData(event, form, formData) {
    this._saveWoundsScroll();

    const data = formData.object;

    for (const key of Object.keys(data)) {
      if (key.startsWith("items.")) delete data[key];
    }
    if (data.items && typeof data.items === "object") {
      delete data.items;
    }

    if (!data.name) {
      data.name = this.document.name;
    }

    return super._prepareSubmitData(event, form, formData);
  }

  async _prepareBackground(actor) {
    const bgTypes = ["specialization", "origin", "profession"];
    const slots = { specialization: null, origin: null, profession: null, disease: null, extras: [] };
    const seen = { specialization: false, origin: false, profession: false };

    const diseaseStates = ["none", "firstSymptoms", "acute", "critical", "terminal"];
    const diseaseStateLabels = {
      none:          game.i18n.localize("NEUROSHIMA.Disease.State.None"),
      firstSymptoms: game.i18n.localize("NEUROSHIMA.Disease.State.FirstSymptoms"),
      acute:         game.i18n.localize("NEUROSHIMA.Disease.State.Acute"),
      critical:      game.i18n.localize("NEUROSHIMA.Disease.State.Critical"),
      terminal:      game.i18n.localize("NEUROSHIMA.Disease.State.Terminal")
    };

    for (const item of actor.items) {
      if (item.type === "disease" && !slots.disease) {
        const currentState = item.system.currentState ?? "none";
        const stateIndex = diseaseStates.indexOf(currentState);
        const filledCount = Math.max(0, stateIndex);
        const stateDots = [0, 1, 2, 3].map(i => ({
          index: i,
          filled: i < filledCount,
          label: diseaseStateLabels[diseaseStates[i + 1]] ?? ""
        }));
        slots.disease = {
          id: item.id,
          name: item.name,
          img: item.img,
          type: item.type,
          system: item.system,
          currentState,
          stateIndex,
          stateLabel: diseaseStateLabels[currentState] ?? currentState,
          stateDots
        };
        continue;
      }

      if (!bgTypes.includes(item.type)) continue;
      const slot = item.type;
      const enriched = item.system.bonusText
        ? await foundry.applications.ux.TextEditor.enrichHTML(item.system.bonusText, { relativeTo: item, rollData: item.getRollData?.() ?? {} })
        : "";
      const activeSpecializations = slot === "specialization" && item.system.skillSpecializations
        ? Object.entries(item.system.skillSpecializations).filter(([, v]) => v).map(([k]) => k)
        : [];
      const wrapped = { id: item.id, name: item.name, img: item.img, type: item.type, system: item.system, bonusEnriched: enriched, activeSpecializations };
      if (!seen[slot]) {
        slots[slot] = wrapped;
        seen[slot] = true;
      } else {
        const typeCap = slot.charAt(0).toUpperCase() + slot.slice(1);
        slots.extras.push({ ...wrapped, typeCap });
      }
    }
    return slots;
  }

  _buildEffectTooltips(actor) {
    const attrKeys = Object.keys(NEUROSHIMA.attributes);
    const changesByKey = collectAttributeEffectSources(actor, attrKeys);
    return Object.fromEntries(attrKeys.map(key => {
      const sources = changesByKey[key];
      const total = Number(actor.system.attributeTotals?.[key] ?? 0);
      const sourceTotal = sources
        .filter(source => source.signed !== false)
        .reduce((sum, source) => sum + Number(source.value ?? 0), 0);
      return [key, buildBreakdownTooltip({
        title: NEUROSHIMA.attributes[key]?.label ?? key,
        baseValue: total - sourceTotal,
        sources,
        totalValue: total
      })];
    }));
  }

  /** @override */
  async _processSubmitData(event, form, submitData) {
    for (const key of Object.keys(this.document.system.attributes ?? {})) {
      const path = `system.attributes.${key}`;
      const submitted = foundry.utils.getProperty(submitData, path);
      if (submitted === undefined) continue;
      let aeBonus = 0;
      for (const effect of (this.document.appliedEffects ?? [])) {
        for (const change of effectChanges(effect)) {
          if (change.key === path && ["add", "subtract"].includes(effectChangeType(change))) {
            aeBonus += additiveEffectValue(change, this.document);
          }
        }
      }
      if (aeBonus !== 0) {
        foundry.utils.setProperty(submitData, path, Math.max(0, Number(submitted) - aeBonus));
      }
    }
    for (const key of Object.keys(this.document.system.skills ?? {})) {
      const path = `system.skills.${key}.value`;
      const submitted = foundry.utils.getProperty(submitData, path);
      if (submitted === undefined) continue;
      let aeBonus = 0;
      for (const effect of (this.document.appliedEffects ?? [])) {
        for (const change of effectChanges(effect)) {
          if (change.key === path && ["add", "subtract"].includes(effectChangeType(change))) {
            aeBonus += additiveEffectValue(change, this.document);
          }
        }
      }
      if (aeBonus !== 0) {
        foundry.utils.setProperty(submitData, path, Math.max(0, Number(submitted) - aeBonus));
      }
    }
    return super._processSubmitData(event, form, submitData);
  }

  /** @override */
  async _onChangeForm(formConfig, event) {
    const contactId = event.target?.dataset?.contactRelationship;
    if (contactId) {
      const relationship = event.target.value.trim();
      return this._editReputationContacts(contacts => contacts.map(contact =>
        contact.id === contactId ? { ...contact, relationship } : contact
      ));
    }
    if (event.target?.matches?.("[data-speciality-level]")) {
      const input = event.target;
      const item = this.document.items.get(input.closest("[data-item-id]")?.dataset.itemId);
      if (!item) return;
      try { await advanceSpeciality(this.document, item, input.value); }
      catch (error) { ui.notifications.error(error.message); }
      finally { input.value = item._source?.system?.value ?? item.system.value; }
      return;
    }
    const input = event.target;
    const name = input?.getAttribute?.("name") ?? input?.name;

    if (name?.startsWith("items.")) {
      const parts = name.split(".");
      const itemId = parts[1];
      const propertyPath = parts.slice(2).join(".");
      const item = this.document.items.get(itemId);
      if (!item) return;

      // Reputation is an embedded Item, but on character sheets its value
      // participates in the same XP purchase/refund flow as attributes/skills.
      if (item.type === "reputation" && propertyPath === "system.value") {
        return this._onChangeRepValue(event, input, item);
      }

      let value;
      if (input.type === "checkbox") {
        value = input.checked;
      } else if (input.type === "number") {
        value = Math.round(Number(input.value) || 0);
      } else {
        value = input.value;
      }

      game.neuroshima.log("_onChangeForm item update", { itemId, propertyPath, value });
      await item.update({ [propertyPath]: value });
      return;
    }

    const isCharacter = this.document.type === "character";

    const attrMatch = name?.match(/^system\.attributes\.(\w+)$/);
    if (attrMatch) {
      const key    = attrMatch[1];
      const newVal = Number(input.value);
      const oldVal = Number(this.document.system.attributes?.[key]) || 0;
      if (isCharacter && newVal > oldVal) {
        const { getAttrTotalCost, showXpDialog, applyXpEntry } = await import("../helpers/xp.js");
        const cost       = getAttrTotalCost(oldVal, newVal);
        const currentXp  = (Number(this.document.system.xp?.total) || 0) - (Number(this.document.system.xp?.spent) || 0);
        const attrLabel  = game.i18n.localize(NEUROSHIMA.attributes[key]?.label ?? key);
        const desc       = game.i18n.format("NEUROSHIMA.XP.Log.AttributeRaise", { attr: attrLabel, from: oldVal, to: newVal });
        const choice     = await showXpDialog(cost, desc, currentXp);
        if (choice === null) { input.value = oldVal; return; }
        const attrPath = `system.attributes.${key}`;
        let attrAeBonus = 0;
        for (const effect of (this.document.appliedEffects ?? [])) {
          for (const change of effectChanges(effect)) {
            if (change.key === attrPath && ["add", "subtract"].includes(effectChangeType(change))) {
              attrAeBonus += Number(change.value) || 0;
            }
          }
        }
        const storedAttr = Math.max(0, newVal - attrAeBonus);
        const updateData = {};
        foundry.utils.setProperty(updateData, attrPath, storedAttr);
        applyXpEntry(this.document, updateData, choice.free ? 0 : choice.cost, desc, oldVal, attrPath);
        await this.document.update(updateData, { ns_skip_xp: true });
        return;
      } else if (isCharacter && newVal < oldVal) {
        const { getAttrTotalCost, showXpRefundDialog, applyXpEntry } = await import("../helpers/xp.js");
        const refund     = getAttrTotalCost(newVal, oldVal);
        const currentXp  = (Number(this.document.system.xp?.total) || 0) - (Number(this.document.system.xp?.spent) || 0);
        const attrLabel  = game.i18n.localize(NEUROSHIMA.attributes[key]?.label ?? key);
        const desc       = game.i18n.format("NEUROSHIMA.XP.Refund.Attribute", { attribute: attrLabel, from: oldVal, to: newVal });
        const choice     = await showXpRefundDialog(refund, desc, currentXp);
        if (choice === null) { input.value = oldVal; return; }
        const attrPath = `system.attributes.${key}`;
        let attrAeBonus = 0;
        for (const effect of (this.document.appliedEffects ?? [])) {
          for (const change of effectChanges(effect)) {
            if (change.key === attrPath && ["add", "subtract"].includes(effectChangeType(change))) {
              attrAeBonus += Number(change.value) || 0;
            }
          }
        }
        const storedAttr = Math.max(0, newVal - attrAeBonus);
        const updateData = {};
        foundry.utils.setProperty(updateData, attrPath, storedAttr);
        applyXpEntry(this.document, updateData, choice.free ? 0 : choice.cost, desc, oldVal, attrPath);
        await this.document.update(updateData, { ns_skip_xp: true });
        return;
      }
      return super._onChangeForm(formConfig, event);
    }

    const skillMatch = name?.match(/^system\.skills\.(\w+)\.value$/);
    if (skillMatch) {
      const key    = skillMatch[1];
      const newVal = Number(input.value);
      const oldVal = Number(this.document.system.skills?.[key]?.value) || 0;
      if (isCharacter && newVal > oldVal) {
        const { getSkillTotalCost, showXpDialog, applyXpEntry } = await import("../helpers/xp.js");
        const cost       = getSkillTotalCost(key, oldVal, newVal, this.document);
        const currentXp  = (Number(this.document.system.xp?.total) || 0) - (Number(this.document.system.xp?.spent) || 0);
        const skillLabel = game.i18n.localize(`NEUROSHIMA.Skills.${key}`) || key;
        const desc       = game.i18n.format("NEUROSHIMA.XP.Log.SkillRaise", { skill: skillLabel, from: oldVal, to: newVal });
        const choice     = await showXpDialog(cost, desc, currentXp);
        if (choice === null) { input.value = oldVal; return; }
        const skillPath = `system.skills.${key}.value`;
        let valueAeBonus = 0;
        for (const effect of (this.document.appliedEffects ?? [])) {
          for (const change of effectChanges(effect)) {
            if (change.key === skillPath && ["add", "subtract"].includes(effectChangeType(change))) {
              valueAeBonus += Number(change.value) || 0;
            }
          }
        }
        const storedVal  = Math.max(0, newVal - valueAeBonus);
        const updateData = {};
        foundry.utils.setProperty(updateData, skillPath, storedVal);
        applyXpEntry(this.document, updateData, choice.free ? 0 : choice.cost, desc, oldVal, skillPath);
        await this.document.update(updateData, { ns_skip_xp: true });
        return;
      } else if (isCharacter && newVal < oldVal) {
        const { getSkillTotalCost, showXpRefundDialog, applyXpEntry } = await import("../helpers/xp.js");
        const refund     = getSkillTotalCost(key, newVal, oldVal, this.document);
        const currentXp  = (Number(this.document.system.xp?.total) || 0) - (Number(this.document.system.xp?.spent) || 0);
        const skillLabel = game.i18n.localize(`NEUROSHIMA.Skills.${key}`) || key;
        const desc       = game.i18n.format("NEUROSHIMA.XP.Refund.Skill", { skill: skillLabel, from: oldVal, to: newVal });
        const choice     = await showXpRefundDialog(refund, desc, currentXp);
        if (choice === null) { input.value = oldVal; return; }
        const skillPath = `system.skills.${key}.value`;
        let valueAeBonus = 0;
        for (const effect of (this.document.appliedEffects ?? [])) {
          for (const change of effectChanges(effect)) {
            if (change.key === skillPath && ["add", "subtract"].includes(effectChangeType(change))) {
              valueAeBonus += Number(change.value) || 0;
            }
          }
        }
        const storedVal  = Math.max(0, newVal - valueAeBonus);
        const updateData = {};
        foundry.utils.setProperty(updateData, skillPath, storedVal);
        applyXpEntry(this.document, updateData, choice.free ? 0 : choice.cost, desc, oldVal, skillPath);
        await this.document.update(updateData, { ns_skip_xp: true });
        return;
      }
      return super._onChangeForm(formConfig, event);
    }

    if (name === "system.xp.total") {
      if (!isCharacter) return super._onChangeForm(formConfig, event);
      const newVal = Number(input.value);
      const oldVal = Number(this.document.system.xp?.total) || 0;
      if (newVal > oldVal) {
        const amount = newVal - oldVal;
        const { showXpGrantDialog, applyXpGrantEntry } = await import("../helpers/xp.js");
        const result = await showXpGrantDialog(amount);
        if (result === null) {
          input.value = oldVal;
          return;
        }
        const updateData = {};
        foundry.utils.setProperty(updateData, "system.xp.total", newVal);
        applyXpGrantEntry(this.document, updateData, amount, result.reason);
        await this.document.update(updateData, { ns_skip_xp: true });
        return;
      }
      input.value = oldVal;
      return;
    }

    if (name === "system.xp.spent") {
      if (!isCharacter) return super._onChangeForm(formConfig, event);
      const newVal = Math.round(Number(input.value));
      const oldVal = Number(this.document.system.xp?.spent) || 0;
      if (!Number.isFinite(newVal) || newVal < 0) { input.value = oldVal; return; }
      if (newVal === oldVal) return;

      const delta = newVal - oldVal;
      const {
        applyXpSpentAdjustment,
        showXpSpentAdjustmentDialog
      } = await import("../helpers/xp.js");
      const result = await showXpSpentAdjustmentDialog(delta);
      if (result === null) {
        input.value = oldVal;
        return;
      }
      const updateData = {};
      applyXpSpentAdjustment(this.document, updateData, newVal, result.reason);
      await this.document.update(updateData, { ns_skip_xp: true });
      return;
    }

    return super._onChangeForm(formConfig, event);
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    
    const html = this.element;

    // Add listeners for custom actions
    html.querySelectorAll('[data-action="adjustFame"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._onAdjustFame(event, event.currentTarget);
      });
    });

    html.querySelectorAll('[data-action="adjustDiseaseState"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._onAdjustDiseaseState(event, event.currentTarget);
      });
    });

    html.querySelectorAll('.rep-ctx-btn').forEach(el => {
      el.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const wrap = el.closest('.item-wrap[data-item-id]');
        if (wrap) this._showItemContextMenu(event, wrap.dataset.itemId);
      });
    });

    this._initRepGripDrag(html);

    html.querySelectorAll('[data-action="adjustQuantity"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._onAdjustQuantity(event, event.currentTarget);
      });
    });

    html.querySelectorAll('[data-action="modifyDurability"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this._onModifyDurability(event, event.currentTarget);
      });
    });

    html.querySelectorAll('[data-action="modifyAP"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this._onModifyAP(event, event.currentTarget);
      });
    });

    // Right-click to decrement int-type condition icons
    html.querySelectorAll('[data-action="toggleCondition"][data-condition-type="int"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this._onToggleCondition(event, event.currentTarget);
      });
    });

    // Condition value spans — click to ±1/±10, right-click to decrement
    html.querySelectorAll('.condition-int-span').forEach(el => {
      el.addEventListener('click', (event) => {
        event.preventDefault();
        const delta = event.ctrlKey ? 10 : 1;
        const allowNeg = el.dataset.allowNegative === "true";
        let val = parseInt(el.dataset.value, 10) || 0;
        val += delta;
        if (!allowNeg) val = Math.max(0, val);
        el.dataset.value = val;
        el.textContent = val;
        this._onAdjustConditionValue(event, el);
      });
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const delta = event.ctrlKey ? 10 : 1;
        const allowNeg = el.dataset.allowNegative === "true";
        let val = parseInt(el.dataset.value, 10) || 0;
        val -= delta;
        if (!allowNeg) val = Math.max(0, val);
        el.dataset.value = val;
        el.textContent = val;
        this._onAdjustConditionValue(event, el);
      });
    });

    // Transient disease penalty inputs — save on change
    html.querySelectorAll('[data-action="adjustTransientPenalty"]').forEach(el => {
      el.addEventListener('change', (event) => {
        this._onAdjustTransientPenalty(event, event.currentTarget);
      });
    });

    // Item context menu — right-click on .item-wrap
    html.querySelectorAll('.item-wrap[data-item-id]').forEach(wrap => {
      wrap.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._showItemContextMenu(event, wrap.dataset.itemId);
      });
    });

    // Container grid cells — right-click context menu + drag-and-drop
    html.querySelectorAll('.container-grid-cell[data-item-id]').forEach(cell => {
      cell.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._showItemContextMenu(event, cell.dataset.itemId);
      });
      cell.addEventListener('dragover', (event) => {
        event.preventDefault();
        cell.classList.add('drag-over');
      });
      cell.addEventListener('dragleave', () => {
        cell.classList.remove('drag-over');
      });
      cell.addEventListener('drop', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        cell.classList.remove('drag-over');
        const containerId = cell.dataset.itemId;
        const container = this.document.items.get(containerId);
        if (!container || container.type !== "container") return;
        if (container.system.locked && !game.user.isGM) return;
        let dragData;
        try { dragData = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; }
        if (dragData.type !== "Item") return;
        const sourceItem = await fromUuid(dragData.uuid);
        if (!sourceItem || sourceItem.uuid === container.uuid) return;
        const actor = this.document;
        const maxItems = container.system.maxItems;
        if (maxItems > 0) {
          const cnt = actor.items.filter(i => i.getFlag("neuroshima", "containerId") === containerId).length;
          if (cnt >= maxItems) { ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Container.FullWarning")); return; }
        }
        if (sourceItem.actor?.id === actor.id) {
          await sourceItem.setFlag("neuroshima", "containerId", containerId);
        } else {
          const itemData = sourceItem.toObject();
          foundry.utils.setProperty(itemData, "flags.neuroshima.containerId", containerId);
          await actor.createEmbeddedDocuments("Item", [itemData]);
        }
      });
    });

    // Add listeners for paper doll in extended healing panel
    // We check for hotspots repeatedly for a short period if not found immediately
    // to account for ApplicationV2 part injection timing
    const setupHotspots = () => {
      const hotspots = html.querySelectorAll('.body-location-hotspot');
      if (hotspots.length > 0) {
        hotspots.forEach(hotspot => {
          // Avoid duplicate listeners
          if (hotspot.getAttribute('data-listener-active')) return;
          hotspot.setAttribute('data-listener-active', 'true');
          
          hotspot.addEventListener('click', (event) => {
            event.preventDefault();
            const locationKey = event.currentTarget.dataset.location;
            if (this._selectedWoundLocation === locationKey) {
              this._selectedWoundLocation = null;
              this.document.unsetFlag("neuroshima", "selectedWoundLocation");
              this.render({ parts: ["combatWoundsList"] }).then(() => {
                this.element.querySelectorAll('.body-location-hotspot').forEach(hs => {
                  hs.classList.remove('selected');
                });
              });
            } else {
              this._selectedWoundLocation = locationKey;
              this.document.setFlag("neuroshima", "selectedWoundLocation", locationKey);
              this.render({ parts: ["combatWoundsList"] }).then(() => {
                this._onPaperDollLocationSelect(event, event.currentTarget);
              });
            }
          });
        });
        
        // Initialize paper doll with saved location
        this._initializeWoundLocationPanel(this.element);
        return true;
      }
      return false;
    };

    if (!setupHotspots()) {
      // Try again after a short delay if not found immediately
      setTimeout(setupHotspots, 100);
    }
    
    // Re-attach listeners to wounds list if it was updated
    const woundItems = html.querySelectorAll('.wounds-list-part .wound-item');
    if (woundItems.length > 0) {
      game.neuroshima?.log("_onRender: Wound items found, listeners should be handled by form", {
        count: woundItems.length
      });
    }

    // Restore wounds list scroll position if previously saved
    if (this._woundsScrollTop != null) {
      const container = html.querySelector(".wounds-list-container");
      if (container) {
        container.scrollTop = this._woundsScrollTop;
      }
      this._woundsScrollTop = null;
    }

    // Melee combat listeners (Neuroshima 1.5)
    html.querySelectorAll('[data-action="ignore-melee"]').forEach(el => {
      el.addEventListener('click', (event) => {
        event.preventDefault();
        this._onIgnoreMelee(event);
      });
    });

    // Explicit drag-and-drop for actor-owned effects (not from items)
    html.querySelectorAll('.effect-row[data-effect-id]').forEach(el => {
      if (el.dataset.itemId) return;
      el.setAttribute('draggable', 'true');
      el.addEventListener('dragstart', (event) => {
        event.stopPropagation();
        const effectId = el.dataset.effectId;
        const effect = this.document.effects.get(effectId);
        if (!effect) return;
        event.dataTransfer.setData("text/plain", JSON.stringify(effect.toDragData()));
      });
    });



  }

  /**
   * Initialize wound location panel - ensures active class is set and wounds are visible
   * @private
   */
  _initializeWoundLocationPanel(html) {
    const hotspots = html.querySelectorAll('.body-location-hotspot');
    const targetHotspot = Array.from(hotspots).find(h => h.dataset.location === this._selectedWoundLocation);
    
    game.neuroshima?.log("_initializeWoundLocationPanel", {
      hotspotsFound: hotspots.length,
      selectedLocation: this._selectedWoundLocation,
      targetFound: !!targetHotspot
    });
    
    if (targetHotspot) {
      this._onPaperDollLocationSelect(null, targetHotspot);
    } else {
      game.neuroshima?.log("_initializeWoundLocationPanel: no location selected, showing all wounds");
    }
  }

  /** @override */
  _onUpdate(changed, options, userId) {
    const changedKeys = Object.keys(changed);
    let itemsChanged = false;
    let onlyWoundsChanged = true;
    let hpChanged = false;

    // Save wounds list scroll position
    this._saveWoundsScroll();

    for (const key of changedKeys) {
      if (key === "items") {
        itemsChanged = true;
        // Check array-based update
        const updates = Array.isArray(changed.items) ? changed.items : [];
        for (const itemData of updates) {
          const item = this.document.items.get(itemData._id);
          if (item && item.type !== "wound") onlyWoundsChanged = false;
        }
      } else if (key.startsWith("items.")) {
        itemsChanged = true;
        const parts = key.split(".");
        const itemId = parts[1];
        const item = this.document.items.get(itemId);
        if (item && item.type !== "wound") onlyWoundsChanged = false;
      } else if (key.includes("hp") || key.includes("health")) {
        hpChanged = true;
      } else {
        onlyWoundsChanged = false;
      }
    }

    let renderPromise;
    if (itemsChanged) {
      if (onlyWoundsChanged) {
        renderPromise = this.render({ parts: ["header", "combatWoundsList"] });
      } else {
        renderPromise = this.render({ parts: ["header", "combat", "combatPaperDoll", "combatWoundsList", "inventory"] });
      }
    } else if (hpChanged) {
      renderPromise = this.render({ parts: ["header", "combat", "combatPaperDoll", "combatWoundsList"] });
    } else {
      return super._onUpdate(changed, options, userId);
    }

    return renderPromise;
  }

  /**
   * Saves the current scroll position of the wounds list.
   * @private
   */
  _saveWoundsScroll() {
    const container = this.element?.querySelector(".wounds-list-container");
    if (container) {
      this._woundsScrollTop = container.scrollTop;
    }
  }

  /** @override */
  _onCreateDocuments(documents, options, userId) {
    if (documents.some(d => d.type === "wound")) {
      this._saveWoundsScroll();
    }
    return super._onCreateDocuments(documents, options, userId);
  }

  /** @override */
  _onUpdateDocuments(documents, options, userId) {
    if (documents.some(d => d.type === "wound")) {
      this._saveWoundsScroll();
    }
    return super._onUpdateDocuments(documents, options, userId);
  }

  /** @override */
  _onDeleteDocuments(documents, options, userId) {
    if (documents.some(d => d.type === "wound")) {
      this._saveWoundsScroll();
    }
    return super._onDeleteDocuments(documents, options, userId);
  }

  /** @override */
  _onDragStart(event) {
    const el = event.currentTarget;
    const effectId = el.dataset.effectId;
    if (effectId && !el.dataset.itemId) {
      const effect = this.document.effects.get(effectId);
      if (effect) {
        event.dataTransfer.setData("text/plain", JSON.stringify(effect.toDragData()));
        return;
      }
    }
    return super._onDragStart(event);
  }

  /** @override */
  async _onDropActiveEffect(event, data) {
    const effect = await ActiveEffect.fromDropData(data);
    if (!effect) return false;
    if (!this.document.isOwner) return false;
    if (this.document.uuid === effect.parent?.uuid) return false;
    const effectData = effect.toObject();
    delete effectData._id;
    effectData.transfer = false;
    game.neuroshima.log(`[DragDrop] Dropping effect "${effect.name}" onto actor "${this.document.name}"`);
    return this.document.createEmbeddedDocuments("ActiveEffect", [effectData]);
  }

  /** @override */
  async _onDrop(event) {
    if (event._nsHandled) return;
    event._nsHandled = true;
    game.neuroshima.log("_onDrop triggered");
    const rawData = foundry.applications.ux.TextEditor.getDragEventData(event) ?? {};
    if (event.target.closest(".reputation-contacts.active")) {
      if (rawData.type === "Token" && rawData.uuid) {
        const token = await fromUuid(rawData.uuid);
        return this._onDropActor(event, token?.actor);
      }
      if (rawData.type !== "Actor") return;
    }
    if (rawData.fromChatCard) {
      event._fromChatCard = true;
      event._itemCardMessageId = rawData.messageId ?? null;
    }
    return super._onDrop(event);
  }

  /** Link a dropped actor only inside the contacts panel. */
  async _onDropActor(event, data) {
    if (!event.target.closest(".reputation-contacts.active")) return super._onDropActor(event, data);
    if (!this.isEditable || !this.document.isOwner || !game.settings.get("neuroshima", "reputationShowContacts")) return;
    const actor = data?.documentName === "Actor" ? data : data?.uuid && await fromUuid(data.uuid);
    if (!actor || !CONTACT_TYPES.has(actor.type) || !actor.testUserPermission(game.user, "LIMITED")) return;
    if (actor.uuid === this.document.uuid) return;
    return this._editReputationContacts(contacts => usesLinkedActorData(actor) && contacts.some(c => c.uuid === actor.uuid)
      ? contacts : [...contacts, { id: foundry.utils.randomID(), uuid: actor.uuid, relationship: "" }]);
  }

  async _onOpenReputationContact(event, target) {
    const uuid = target.dataset.uuid;
    if (!this.document.system.reputationContacts?.some(contact => contact.uuid === uuid)) return;
    const actor = await resolveVisibleContact(uuid);
    if (!actor) return ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Reputation.ContactUnavailable"));
    return actor.sheet.render(true);
  }

  async _onRemoveReputationContact(event, target) {
    return this._editReputationContacts(contacts => contacts.filter(c => c.id !== target.dataset.contactId));
  }

  async _editReputationContacts(edit) {
    if (!this.isEditable || !this.document.isOwner || !game.settings.get("neuroshima", "reputationShowContacts")) return;
    const contacts = this.document.system.reputationContacts ?? [];
    const updated = edit(contacts);
    if (updated !== contacts) await this.document.update({ "system.reputationContacts": updated });
  }

  /** @override */
  async _onDropItem(event, item) {
    game.neuroshima.log("_onDropItem triggered", {item});

    // In ApplicationV2 the second argument is already a Document; handle both cases for safety
    const sourceItem = (item instanceof foundry.abstract.Document) ? item : await NeuroshimaItem.fromDropData(item);
    if ( !sourceItem ) return super._onDropItem(event, item);

    // Check if ammo is being dropped onto a magazine or a weapon with a loaded magazine
    const targetEl = event.target.closest(".magazine-container, .magazine-item-row, .equipment-item, .item[data-item-id]");
    const targetId = targetEl?.dataset.itemId;
    let targetItem = this.document.items.get(targetId);

    // If the target is not a magazine, check if it is a ranged weapon with an assigned magazine
    if (targetItem && targetItem.type !== "magazine") {
        if (targetItem.type === "weapon" && ["ranged", "launcher"].includes(targetItem.system.weaponType) && targetItem.system.magazine) {
            targetItem = this.document.items.get(targetItem.system.magazine);
        }
    }

    if (sourceItem.type === "ammo" && targetItem?.type === "magazine") {
        event.stopPropagation();
        this._onLoadAmmoIntoMagazine(sourceItem, targetItem);
        return false;
    }

    if (sourceItem.type === "weapon-mod" || sourceItem.type === "armor-mod") {
        const dropTarget = event.target.closest("[data-item-id]");
        const dropTargetItem = this.document.items.get(dropTarget?.dataset.itemId);
        const isValidTarget = dropTargetItem && (
          (sourceItem.type === "weapon-mod" && dropTargetItem.type === "weapon") ||
          (sourceItem.type === "armor-mod"  && dropTargetItem.type === "armor")
        );
        if (isValidTarget && sourceItem.actor?.id === this.document.id) {
          await installMod(dropTargetItem, sourceItem);
          return;
        }
        return super._onDropItem(event, item);
    }

    if (["specialization", "origin", "profession"].includes(sourceItem.type)) {
      return this._onDropBackgroundItem(event, sourceItem, item);
    }

    if (sourceItem.type === "disease" && ["character", "npc"].includes(this.document.type)) {
      return this._onDropDiseaseItem(event, sourceItem);
    }

    if (sourceItem.type === "trick" && this.document.type === "character") {
      const alreadyOwned = this.document.items.some(i => i.type === "trick" && i.name === sourceItem.name);
      if (!alreadyOwned) {
        const { TRICK_COST, showXpDialog, applyXpEntry } = await import("../helpers/xp.js");
        const actor = this.document;
        const currentXp = actor.system.xp?.current ?? 0;
        const result = await showXpDialog(
          TRICK_COST,
          game.i18n.format("NEUROSHIMA.XP.Dialog.TrickDescription", { name: sourceItem.name }),
          currentXp
        );
        if (result === null) return false;
        {
          const changed = {};
          applyXpEntry(actor, changed, result.free ? 0 : result.cost, sourceItem.name, null, null);
          await actor.update(changed);
        }
      }
    }

    const fromChatCard = event._fromChatCard || item?.fromChatCard;

    if (fromChatCard) {
        const msgId = event._itemCardMessageId ?? item?.messageId;
        if (msgId) {
            const preventSelfTake = game.settings.get("neuroshima", "itemCardPreventSelfTake") ?? false;
            if (preventSelfTake) {
                const msg = game.messages.get(msgId);
                const sourceActorId = msg?.getFlag("neuroshima", "itemCard")?.sourceActorId;
                if (sourceActorId && sourceActorId === this.document.id) {
                    ui.notifications.warn(game.i18n.localize("NEUROSHIMA.ItemCard.SelfTakeBlocked"));
                    return;
                }
            }
        }
        const itemData = sourceItem.toObject();
        delete itemData._id;
        await this.document.createEmbeddedDocuments("Item", [itemData]);
        if (msgId) {
            const { NeuroshimaChatMessage } = await import("../documents/chat-message.js");
            await NeuroshimaChatMessage.decrementItemCardLimit(msgId);
        }
        return;
    }

    const result = await super._onDropItem(event, item);
    
    if (result && event.ctrlKey && sourceItem.actor && (sourceItem.actor.id !== this.document.id)) {
        await sourceItem.delete();
        game.neuroshima.log(`Moved item ${sourceItem.name} from actor ${sourceItem.actor.name} to ${this.document.name}`);
    }
    
    return result;
  }

  /**
   * Handle dropping a background item (specialization / origin / profession) onto the actor.
   * Replaces any existing item of the same type and updates system text field.
   * @private
   */
  async _onDropBackgroundItem(event, sourceItem, rawDropData) {
    const actor = this.document;
    const type = sourceItem.type;
    const fieldMap = { specialization: "system.specialization", origin: "system.origin", profession: "system.profession" };
    const fieldPath = fieldMap[type];

    const existing = actor.items.filter(i => i.type === type && i.id !== sourceItem.id);
    for (const old of existing) await old.delete();

    let created;
    if (sourceItem.parent?.id !== actor.id) {
      const itemData = sourceItem.toObject();
      delete itemData._id;

      if (["origin", "profession"].includes(type)) {
        itemData.system.traitChoices = await collectTraitSnapshots(sourceItem);
        itemData.system.traits = [];
      }

      [created] = await actor.createEmbeddedDocuments("Item", [itemData]);
      if (sourceItem.actor && sourceItem.actor.id !== actor.id) await sourceItem.delete();
    } else {
      created = sourceItem;
    }

    const updateData = { [fieldPath]: created.name };

    if (type === "specialization" && created.system.skillSpecializations) {
      for (const [specKey, enabled] of Object.entries(created.system.skillSpecializations)) {
        if (enabled) updateData[`system.specializations.${specKey}`] = true;
      }
    }

    await actor.update(updateData);
    game.neuroshima.log(`[Background] dropped ${type} "${created.name}" onto actor "${actor.name}"`);

    if (["origin", "profession"].includes(type)) {
      // The choice dialog must not compete with an Immediate script dialog.
      // Wait for every applyEffect/Immediate script on the newly-created item.
      await created.waitForCreateEffectScripts?.();

      const traitChoices = await collectTraitSnapshots(created);
      if (traitChoices.length > 0) {
        if ((created.system.traitChoices?.length ?? 0) !== traitChoices.length || (created.system.traits?.length ?? 0) > 0) {
          await created.update({ "system.traitChoices": traitChoices, "system.traits": [] });
        }
        await this._showTraitChoiceDialog(traitChoices, created.name, created.id, type, actor, created, fieldPath);
      } else {
        game.neuroshima?.log?.(`[Background] "${created.name}" has no trait snapshots to choose from`);
      }
    }
  }

  async _onDropDiseaseItem(event, sourceItem) {
    const actor = this.document;

    if (sourceItem.parent?.id !== actor.id) {
      await actor.createEmbeddedDocuments("Item", [sourceItem.toObject()]);
      if (sourceItem.actor && sourceItem.actor.id !== actor.id) await sourceItem.delete();
    }
    game.neuroshima.log(`[Disease] dropped "${sourceItem.name}" onto actor "${actor.name}"`);
  }

  async _onAdjustDiseaseState(event, target) {
    const itemId = target.dataset.itemId;
    const item = this.document.items.get(itemId);
    if (!item || item.type !== "disease") return;

    const states = ["none", "firstSymptoms", "acute", "critical", "terminal"];
    const current = item.system.currentState ?? "none";
    const currentIndex = states.indexOf(current);

    let newIndex;
    if (event.button === 2 || event.type === "contextmenu") {
      newIndex = Math.max(0, currentIndex - 1);
    } else {
      newIndex = Math.min(4, currentIndex + 1);
    }

    const newState = states[Math.max(0, Math.min(4, newIndex))];
    await item.update({ "system.currentState": newState });
  }

  async _onAdjustTransientPenalty(event, target) {
    const itemId = target.dataset.itemId;
    const item = this.document.items.get(itemId);
    if (!item || item.type !== "disease") return;
    const value = parseInt(target.value) || 0;
    await item.update({ "system.transientPenalty": value });
  }

  async _showTraitChoiceDialog(traitSnapshots, sourceName, sourceItemId, sourceType, actor, sourceCreatedItem, sourceFieldPath) {
    const choices = traitSnapshots
      .map(snapshot => ({ snapshot, preview: traitSnapshotPreview(snapshot) }))
      .filter(choice => choice.preview);
    if (choices.length === 0) return;

    const prompt = game.i18n.format("NEUROSHIMA.Traits.ChooseTraitPrompt", { source: sourceName });
    const chosenId = await NeuroshimaChoiceRouter.chooseTraitCopies(
      actor,
      choices.map(({ preview }) => preview),
      prompt
    );

    if (!chosenId) {
      if (sourceCreatedItem) {
        await sourceCreatedItem.delete();
        if (sourceFieldPath) await actor.update({ [sourceFieldPath]: "" });
        game.neuroshima.log(`[Trait] Dialog cancelled — removed "${sourceName}" from actor "${actor.name}"`);
      }
      return;
    }

    const chosenSnapshot = choices.find(({ preview }) => preview.id === chosenId)?.snapshot;
    const itemData = itemDataFromTraitSnapshot(chosenSnapshot);
    if (!itemData) return;

    const existingLinked = actor.items.filter(i =>
      i.type === "trait" && i.getFlag?.("neuroshima", "traitSource")?.itemId === sourceItemId
    );
    for (const old of existingLinked) await old.delete();

    foundry.utils.setProperty(itemData, "flags.neuroshima.traitSource", {
      type: sourceType,
      itemId: sourceItemId,
      name: sourceName
    });
    await actor.createEmbeddedDocuments("Item", [itemData]);
    game.neuroshima.log(`[Trait] Copied trait "${itemData.name}" from "${sourceName}" to actor "${actor.name}" (embedded snapshot)`);
  }

  /**
   * Handle loading ammo into a magazine.
   * @private
   */
  async _onLoadAmmoIntoMagazine(ammo, magazine) {
      game.neuroshima.log("Initializing ammo loading", { ammo, magazine });
      const ammoCategory = getAmmoCategory(ammo);
      const hasLoadedAmmo = Array.from(magazine.system.contents ?? [])
          .some(stack => Number(stack?.quantity ?? 0) > 0);
      const loadedCategory = hasLoadedAmmo
          ? getMagazineAmmoCategory(magazine, null)
          : null;
      if (loadedCategory && ammoCategory !== loadedCategory) {
          ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.AmmoCategoryMismatch"));
          return;
      }
      const ammoCaliber = String(ammo.system.caliber ?? "").trim();
      const magazineCaliber = String(magazine.system.caliber ?? "").trim();
      if (magazineCaliber && ammoCaliber && magazineCaliber !== ammoCaliber) {
          ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.AmmoCaliberMismatch"));
          return;
      }
      const amount = await AmmunitionLoadingDialog.wait({ ammo, magazine });
      if (!amount || isNaN(amount)) {
          game.neuroshima.log("Ammo loading cancelled or no quantity specified");
          return;
      }

      const contents = [...(magazine.system.contents || [])];
      
      const ammoData = {
          ammoId: ammo.id,
          name: ammo.name,
          img: ammo.img,
          quantity: amount,
          ammoSnapshot: createAmmoSnapshot(ammo),
          overrides: {
              enabled: ammo.system.isOverride,
              damage: ammo.system.overrideDamage ? ammo.system.damage : null,
              piercing: ammo.system.overridePiercing ? ammo.system.piercing : null,
              jamming: ammo.system.overrideJamming ? ammo.system.jamming : null,
              // Copy pellet parameters as magazine stack overrides (LIFO order)
              isPellet: ammo.system.isPellet,
              pelletCount: ammo.system.isPellet ? (ammo.system.pelletCount || 1) : 1,
              pelletRanges: ammo.system.isPellet ? ammo.system.pelletRanges : null
          }
      };

      game.neuroshima.log("Przygotowanie danych amunicji do dodania", ammoData);

      // Push new ammo onto the magazine stack — merge with the top entry if identical
      const lastStack = contents[contents.length - 1];
      if (this._isSameAmmo(lastStack, ammoData)) {
          lastStack.quantity += ammoData.quantity;
          game.neuroshima.log("Merged with matching stack in magazine", { lastStack });
      } else {
          contents.push(ammoData);
      }

      game.neuroshima.log("Updating magazine contents", { contents });
      // The first projectile loaded into an empty magazine determines whether
      // it is a regular firearm magazine or a launcher magazine.
      await magazine.update({
          "system.contents": contents,
          "system.ammoCategory": ammoCategory
      });
      
      // Deduct the loaded ammo from inventory
      if (ammo.system.quantity <= amount) {
          game.neuroshima.log("Removing empty ammo stack from inventory");
          await ammo.delete();
      } else {
          game.neuroshima.log("Updating ammo quantity in inventory", { remaining: ammo.system.quantity - amount });
          await ammo.update({ "system.quantity": ammo.system.quantity - amount });
      }

      ui.notifications.info(game.i18n.format("NEUROSHIMA.Notifications.AmmoLoaded", {
          amount,
          ammo: ammo.name,
          mag: magazine.name
      }));
  }

  /**
   * Handle unloading a magazine.
   * @private
   */
  async _onUnloadMagazine(event, target) {
      const magId = typeof target === 'string' ? target : target.closest("[data-item-id]").dataset.itemId;
      const magazine = this.document.items.get(magId);
      if (!magazine || magazine.type !== "magazine") return;

      const contents = magazine.system.contents;
      if (!contents.length) return;

      // Group identical consecutive stacks in the magazine contents before unloading to inventory
      // to avoid creating multiple separate items if they are already identical.
      const groupedContents = [];
      for (const stack of contents) {
          const last = groupedContents[groupedContents.length - 1];
          if (this._isSameAmmo(last, stack)) {
              last.quantity += stack.quantity;
          } else {
              groupedContents.push(stack);
          }
      }

      const actor = this.document;

      // Return ammo to inventory
      for (const stack of groupedContents) {
          // Find an existing ammo stack of the same type (name, caliber, and identical overrides)
          let existingAmmo = actor.items.find(i => {
              if (i.type !== "ammo" || i.name !== stack.name || i.system.caliber !== magazine.system.caliber) return false;
              return this._isSameAmmo(i, stack);
          });
          
          if (existingAmmo) {
              await existingAmmo.update({ "system.quantity": existingAmmo.system.quantity + stack.quantity });
          } else {
              // No matching stack — create a new ammo item
              await NeuroshimaItem.create({
                  name: stack.name,
                  type: "ammo",
                  img: stack.img || "systems/neuroshima/assets/img/ammo.svg",
                  system: {
                      quantity: stack.quantity,
                      ...(stack.ammoSnapshot ?? {}),
                      caliber: stack.ammoSnapshot?.caliber ?? magazine.system.caliber,
                      // Restore stats from the saved magazine stack entry
                      isOverride: stack.overrides?.enabled || false,
                      overrideDamage: !!stack.overrides?.damage,
                      damage: stack.overrides?.damage || "L",
                      overridePiercing: !!stack.overrides?.piercing,
                      piercing: stack.overrides?.piercing || 0,
                      overrideJamming: !!stack.overrides?.jamming,
                      jamming: stack.overrides?.jamming || 20,
                      isPellet: stack.overrides?.isPellet || false,
                      pelletCount: stack.overrides?.pelletCount || 1,
                      pelletRanges: stack.overrides?.pelletRanges || null
                  }
              }, { parent: actor });
          }
      }

      await magazine.update({ "system.contents": [] });
      ui.notifications.info(game.i18n.format("NEUROSHIMA.Notifications.MagazineUnloaded", { name: magazine.name }));
  }

  /**
   * Compare two ammo stacks or an item and a stack definition to see if they are identical in stats.
   * @private
   */
  _isSameAmmo(s1, s2) {
      if (!s1 || !s2) return false;
      if (s1.name !== s2.name) return false;
      
      // Handle comparing Actor Item to Magazine Stack or Magazine Stack to Magazine Stack
      const getStats = (obj) => {
          if (obj.system) { // Actor Item
              const s = obj.system;
              return {
                  snapshot: createAmmoSnapshot(obj),
                  damage: s.damage ?? "L",
                  piercing: s.piercing ?? 0,
                  jamming: s.jamming ?? 20,
                  isPellet: !!s.isPellet,
                  pelletCount: s.pelletCount ?? 1,
                  pelletRanges: s.pelletRanges || null,
                  enabled: !!s.isOverride
              };
          } else { // Magazine Stack
              const o = obj.overrides || {};
              return {
                  snapshot: obj.ammoSnapshot ?? {},
                  damage: o.damage ?? "L",
                  piercing: o.piercing ?? 0,
                  jamming: o.jamming ?? 20,
                  isPellet: !!o.isPellet,
                  pelletCount: o.pelletCount ?? 1,
                  pelletRanges: o.pelletRanges || null,
                  enabled: !!o.enabled
              };
          }
      };

      const stats1 = getStats(s1);
      const stats2 = getStats(s2);

      let samePelletStats = true;
      if (stats1.isPellet && stats2.isPellet) {
          samePelletStats = stats1.pelletCount === stats2.pelletCount;
          if (samePelletStats && stats1.pelletRanges && stats2.pelletRanges) {
              samePelletStats = JSON.stringify(stats1.pelletRanges) === JSON.stringify(stats2.pelletRanges);
          }
      }

      return stats1.damage === stats2.damage && 
             stats1.piercing === stats2.piercing && 
             stats1.jamming === stats2.jamming && 
             stats1.isPellet === stats2.isPellet &&
             stats1.enabled === stats2.enabled &&
             JSON.stringify(stats1.snapshot) === JSON.stringify(stats2.snapshot) &&
             samePelletStats;
  }

  /**
   * Handle changing the actor profile image.
   */
  async _onEditImage(event, target) {
    const actor = this.document;
    const tokenizerMod = game.modules.get("tokenizer");
    if (tokenizerMod?.active) {
      if (typeof TokenizerManager !== "undefined" && TokenizerManager.tokenizeActor) {
        return TokenizerManager.tokenizeActor(actor);
      }
      if (tokenizerMod.api?.launch) return tokenizerMod.api.launch(actor);
      if (tokenizerMod.api?.tokenizeActor) return tokenizerMod.api.tokenizeActor(actor);
    }
    return new foundry.applications.apps.FilePicker.implementation({
      type: "image",
      current: actor.img,
      callback: async path => {
        await actor.update({ img: path });
      }
    }).browse();
  }

  async _onRollAttribute(event, target) {
    const attrKey = target.dataset.attribute;
    const actor = this.document;
    const system = actor.system;
    
    const attrValue = system.attributeTotals[attrKey];
    const label = game.i18n.localize(NEUROSHIMA.attributes[attrKey].label);

    return NeuroshimaActorSheet._showRollDialog({
      stat: attrValue,
      skill: 0,
      label: label,
      actor: actor,
      isSkill: false,
      currentAttribute: attrKey
    });
  }

  async _onRollSkill(event, target) {
    if (event.target.closest("input, button, a, select")) return;
    if (target.classList.contains("knowledge-editing")) return;
    const skillKey = target.dataset.skill;
    const actor = this.document;
    const system = actor.system;

    // Find which attribute this skill belongs to
    let attrKey = "";
    for (const [aKey, specs] of Object.entries(NEUROSHIMA.skillConfiguration)) {
      for (const skills of Object.values(specs)) {
        if (skills.includes(skillKey)) {
          attrKey = aKey;
          break;
        }
      }
      if (attrKey) break;
    }

    const statValue = system.attributeTotals[attrKey];
    const skillValue = system.skillTotals?.[skillKey] ?? system.skills[skillKey].value;

    let label;
    if (skillKey.startsWith("knowledge")) {
      const customLabel = system.skills[skillKey]?.label?.trim();
      label = customLabel || game.i18n.localize(`NEUROSHIMA.Skills.${skillKey}`);
    } else {
      label = game.i18n.localize(`NEUROSHIMA.Skills.${skillKey}`);
    }

    return NeuroshimaActorSheet._showRollDialog({
      stat: statValue,
      skill: skillValue,
      label: label,
      actor: actor,
      isSkill: true,
      currentAttribute: attrKey,
      skillKey
    });
  }

  _onToggleKnowledgeEdit(event, target) {
    const skillKey = target.dataset.skill;
    const skillItem = target.closest(".skill-item");
    const labelEl = skillItem.querySelector(".skill-knowledge-label");
    const input = skillItem.querySelector(".skill-label-input");
    const icon = target.querySelector("i");
    const isEditing = skillItem.classList.contains("knowledge-editing");

    if (isEditing) {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      skillItem.classList.remove("knowledge-editing");
      const newLabel = input.value.trim();
      const fallback = game.i18n.localize(`NEUROSHIMA.Skills.${skillKey}`);
      labelEl.textContent = newLabel ? newLabel : fallback;
      icon.className = "fas fa-check";
      requestAnimationFrame(() => { icon.className = "fas fa-pen"; });
    } else {
      skillItem.classList.add("knowledge-editing");
      input.focus();
      input.select();
      icon.className = "fas fa-check";
    }
  }

  /**
   * Prepare equipped weapons and grenades for the combat tab.
   * Grenades share the combat presentation, but keep their dedicated roll
   * action and never enter the regular weapon/ammunition resolver.
   */
  _prepareCombatWeapons(items) {
    const weapons = items.filter(i =>
      ["weapon", "grenade"].includes(i.type) && i.system.equipped
    );
    const magazines = items.filter(i => i.type === "magazine");

    return weapons.map(weapon => {
      const wData = weapon.system;

      if (weapon.type === "grenade") {
        const blastZones = Array.from(wData.blastZones ?? []);
        return {
          id: weapon.id,
          uuid: weapon.uuid,
          name: weapon.name,
          img: weapon.img,
          type: "grenade",
          isGrenade: true,
          quantity: Number(wData.quantity ?? 0),
          freeThrowDistance: Number(
            game.neuroshima?.config?.grenadeBaseRange
              ?? NEUROSHIMA.grenadeBaseRange
              ?? 10
          ),
          maxRange: blastZones.length
            ? Math.max(...blastZones.map(zone => Number(zone.radius) || 0))
            : 0,
          jammed: false
        };
      }

      const weaponObj = {
        id: weapon.id,
        uuid: weapon.uuid,
        name: weapon.name,
        img: weapon.img,
        type: wData.weaponType,
        attack: wData.attackBonus || 0,
        defense: wData.defenseBonus || 0,
        damage: wData.damage || "",
        piercing: wData.piercing || 0,
        fireRate: wData.fireRate || 0,
        jammed: !!wData.jammed
      };

      if (wData.weaponType === "melee") {
        weaponObj.damage = [wData.damageMelee1, wData.damageMelee2, wData.damageMelee3].filter(d => d).join("/");
      } else {
        // Handle ranged and thrown weapon ammo stats
        let ammoJamming = wData.jamming || 20;
        
        // Find matching magazine
        // We only show a magazine if it's explicitly selected by ID or Name
        let magazine = null;
        if (wData.magazine) {
            magazine = magazines.find(m => m.id === wData.magazine || m.name === wData.magazine);
        }
        
        if (magazine) {
          const contents = magazine.system.contents || [];
          weaponObj.magazine = {
            id: magazine.id,
            name: magazine.name,
            count: magazine.system.totalCount,
            max: magazine.system.capacity,
            contents: contents,
            contentsReversed: [...contents].reverse(),
            tooltip: contents.length > 0 ? [...contents].reverse().map(c => {
                let s = `• ${c.name} (x${c.quantity})`;
                if (c.overrides?.enabled) {
                    const mods = [];
                    if (c.overrides.damage) mods.push(`Obr: ${c.overrides.damage}`);
                    if (c.overrides.piercing !== null) mods.push(`PP: ${c.overrides.piercing}`);
                    if (c.overrides.jamming !== null) mods.push(`Zac: ${c.overrides.jamming}`);
                    if (mods.length) s += ` [${mods.join(", ")}]`;
                }
                return s;
            }).join("\n") : game.i18n.localize("NEUROSHIMA.Items.Fields.None")
          };
          
          if (contents.length > 0) {
              const topStack = contents[contents.length - 1];
              // Stats for next shot (TOP of LIFO stack)
              weaponObj.damage = topStack.overrides?.enabled && topStack.overrides.damage ? topStack.overrides.damage : wData.damage;
              weaponObj.piercing = topStack.overrides?.enabled && topStack.overrides.piercing !== null ? topStack.overrides.piercing : (wData.piercing || 0);
              
              // Jamming is the weakest link among ALL loaded bullets
              const contentJamming = contents.map(c => 
                  (c.overrides?.enabled && c.overrides.jamming !== null) ? c.overrides.jamming : (wData.jamming || 20)
              );
              ammoJamming = Math.min(wData.jamming || 20, ...contentJamming);
          }
        } else if (wData.weaponType === "thrown" && wData.magazine) {
            // Special handling for thrown weapons using ammo items
            const ammoItem = items.find(i => i.id === wData.magazine);
            if (ammoItem && ammoItem.type === "ammo") {
                weaponObj.damage = (ammoItem.system.isOverride && ammoItem.system.overrideDamage) ? ammoItem.system.damage : wData.damage;
                weaponObj.piercing = (ammoItem.system.isOverride && ammoItem.system.overridePiercing) ? ammoItem.system.piercing : (wData.piercing || 0);
                
                const stackJamming = (ammoItem.system.isOverride && ammoItem.system.overrideJamming) ? ammoItem.system.jamming : (wData.jamming || 20);
                ammoJamming = Math.min(wData.jamming || 20, stackJamming);
                weaponObj.ammoName = ammoItem.name;
                weaponObj.ammoCount = ammoItem.system.quantity;
            }
        }
        
        weaponObj.jamming = ammoJamming;
      }

      return weaponObj;
    });
  }

  /**
   * Group equipped armor by anatomical location and calculate totals.
   */
  _prepareAnatomicalArmor(equippedArmor, actor = null) {
    const locations = {};
    for (const [key, data] of Object.entries(NEUROSHIMA.bodyLocations)) {
      if (data.paperDollOnly) continue;
      locations[key] = { label: data.label, items: [], totalAP: 0, bonusAP: 0 };
    }

    for (const item of equippedArmor) {
      const armor = item.system.armor || {};
      const ratings = getEffectiveArmorRatings(item);
      const resistances = getEffectiveArmorResistances(item);
      const resistanceRatings = getEffectiveArmorResistances(item, { includeDamage: false });
      const damages = armor.damage || {};
      const durDamage = armor.durabilityDamage || 0;
      const durability = armor.durability || 0;

      for (const [loc, rating] of Object.entries(ratings)) {
        if (locations[loc] && (rating > 0 || Object.entries(resistanceRatings).some(([category, row]) => category !== "physical" && Number(row[loc]) > 0))) {
          const locDamage = damages[loc] || 0;
          const currentAP = armorLocationProtects(armor, loc) ? Math.max(0, rating - locDamage) : 0;
          const currentDur = remainingArmorDurability(armor, loc) ?? 0;
          
          locations[loc].totalAP += currentAP;
          locations[loc].items.push({
            id: item.id,
            uuid: item.uuid,
            name: item.name,
            img: item.img,
            durability: durability,
            durabilityDamage: durDamage,
            currentDurability: currentDur,
            rating: rating,
            damage: locDamage,
            currentRating: clampArmor(actor, currentAP),
            explosiveDamaged: Number(armor.resistanceDamage?.explosive?.[loc]) > 0 || !armorLocationProtects(armor, loc),
            explosiveProtection: clampArmor(actor, resistances.explosive?.[loc] ?? 0, "explosive"),
            radiationProtection: armor.radiationProtection ?? 0
          });
        }
      }
    }

    if (actor?.system?.armorBonus) {
      const bonusAll = Number(actor.system.armorBonus.all) || 0;
      for (const key of Object.keys(locations)) {
        const bonusLoc = Number(actor.system.armorBonus[key]) || 0;
        const total = bonusAll + bonusLoc;
        if (total !== 0) {
          locations[key].totalAP += total;
          locations[key].bonusAP = total;
        }
      }
    }

    for (const [key, loc] of Object.entries(locations)) {
      loc.totalAP = clampArmor(actor, loc.totalAP);
      loc.protections = actor ? armorLocationProtections(actor, key) : [];
    }
    const effectBonus = collectArmorEffectSources(actor);
    for (const [key, loc] of Object.entries(locations)) {
      const sources = [
        ...loc.items.map(item => ({ label: item.name, value: item.currentRating })),
        ...[...(effectBonus.all ?? []), ...(effectBonus[key] ?? [])]
          .map(effect => ({ label: effect.name, value: effect.value }))
      ];
      loc.tooltip = buildBreakdownTooltip({
        title: loc.label,
        sources,
        totalValue: loc.totalAP
      });
    }

    return locations;
  }

  /**
   * Handle modifying armor durability damage via click.
   */
  async _onModifyDurability(event, target) {
    return modifyArmorDurability(this, event, target);
  }

  /**
   * Handle modifying armor AP damage via click.
   */
  async _onModifyAP(event, target) {
    const itemId = target.dataset.itemId;
    const location = target.dataset.location;
    const item = this.document.items.get(itemId);
    if (!item || item.type !== "armor" || !location) return;

    const isRightClick = event.type === "contextmenu";
    const currentDamage = item.system.armor?.damage?.[location] || 0;
    const maxAP = item.system.armor?.ratings?.[location] || 0;

    let newDamage = isRightClick ? currentDamage + 1 : currentDamage - 1;
    newDamage = Math.clamp(newDamage, 0, maxAP);

    if (newDamage !== currentDamage) {
      return item.update({ [`system.armor.damage.${location}`]: newDamage });
    }
  }

  /**
   * Handle toggling the healing state of a wound.
   */
  async _onToggleHealing(event, target) {
    const li = target.closest(".item");
    const item = this.document.items.get(li.dataset.itemId);
    if (!item || item.type !== "wound") return;
    
    this._saveWoundsScroll();
    // _onUpdate hook will handle selective rendering of combat part only
    return item.update({ "system.isHealing": !item.system.isHealing });
  }

  async _onToggleActive(event, target) {
    const li = target.closest(".item");
    const item = this.document.items.get(li.dataset.itemId);
    if (!item || item.type !== "wound") return;

    this._saveWoundsScroll();
    return item.update({ "system.isActive": !(item.system.isActive ?? true) });
  }

  /**
   * Handle rolling a weapon attack.
   */
  async _onRollWeapon(event, target) {
    const itemId = target.closest(".item")?.dataset.itemId;
    const weapon = this.document.items.get(itemId);
    if (!weapon) return;
    return this._rollWeapon(weapon, event);
  }

  /** Roll a hand grenade as its own Item type and select a point on the canvas. */
  async _onRollGrenade(event, target) {
    event?.preventDefault();
    event?.stopPropagation();
    event?.stopImmediatePropagation?.();
    if (this._isRolling) return;

    const itemId = target.closest("[data-item-id]")?.dataset.itemId;
    const grenade = this.document.items.get(itemId);
    if (!grenade || grenade.type !== "grenade") return;
    if (Number(grenade.system.quantity ?? 0) <= 0) {
      ui.notifications.warn(game.i18n.format("NEUROSHIMA.Grenade.QuantityEmpty", { name: grenade.name }));
      return;
    }

    this._isRolling = true;
    try {
      let distance = 0;
      let grenadeTargetPoint = null;
      for (const token of game.user.targets ?? []) {
        token.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: true });
      }

      const sourceToken = this._getSourceToken();
      if (sourceToken) {
        await this.minimize();
        const zones = grenade.system.blastZones ?? [];
        const templateRadius = zones.length
          ? Math.max(...zones.map(zone => Number(zone.radius) || 0))
          : 0;
        let targetData;
        try {
          targetData = await this._waitForTarget({ templateRadius, pointOnly: true });
        } finally {
          await this.maximize();
        }
        if (!targetData || targetData.cancelled) {
          this._isRolling = false;
          return;
        }
        distance = Number(targetData.distance ?? 0);
        if (targetData.point) {
          grenadeTargetPoint = targetData.point;
        }
      }

      const dialog = new NeuroshimaGrenadeRollDialog({
        actor: this.document,
        grenade,
        distance,
        grenadeTargetPoint,
        onClose: () => { this._isRolling = false; }
      });
      await dialog.render(true);
    } catch (error) {
      this._isRolling = false;
      console.error("Neuroshima | Failed to start grenade roll", error);
      ui.notifications.error(error.message);
    }
  }

  async _onRollUnarmedMelee(event) {
    return this._rollWeapon(createUnarmedWeapon(this.document), event);
  }

  async _rollWeapon(weapon, event = null) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
    }
    
    // Guard against multiple rapid calls (e.g. double-click)
    if (this._isRolling) {
        game.neuroshima.log("_onRollWeapon: Roll already in progress, ignoring additional click.");
        return;
    }
    this._isRolling = true;

    try {
        game.neuroshima.group(`_onRollWeapon: ${weapon.name}`);
        game.neuroshima.log("Initializing weapon roll");

        // Validate magazine/ammo selection before opening the roll dialog
        const wData = weapon.system;
        const isRanged = wData.weaponType === "ranged";
        const isThrown = wData.weaponType === "thrown";
        const isLauncher = wData.weaponType === "launcher";

        let launcherAmmunition = null;
        if (isLauncher) {
            launcherAmmunition = AmmunitionResolver.resolve(this.document, weapon, 1);
            if (!launcherAmmunition.valid) {
                ui.notifications.warn(game.i18n.localize(launcherAmmunition.reason === "noMagazine"
                  ? "NEUROSHIMA.Notifications.NoMagazineSelected"
                  : "NEUROSHIMA.Notifications.OutOfAmmo"));
                throw new Error(launcherAmmunition.reason);
            }
        }

        if ((isRanged || isThrown) && wData.caliber) {
            if (!wData.magazine) {
                ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.NoMagazineSelected"));
                game.neuroshima.log("Error: No magazine selected");
                throw new Error("No magazine selected");
            }
            
            const magazine = this.document.items.get(wData.magazine);
            if (!magazine || (magazine.type === "magazine" && magazine.system.totalCount <= 0)) {
                ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.OutOfAmmo"));
                game.neuroshima.log("Error: No ammo in magazine");
                throw new Error("Out of ammo");
            }

            if (magazine.type === "ammo" && magazine.system.quantity <= 0) {
                ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.OutOfAmmo"));
                game.neuroshima.log("Error: No ammo in inventory");
                throw new Error("Out of ammo");
            }
        }

        if (wData.jammed && wData.weaponType !== "melee") {
            ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.WeaponIsJammed"));
            game.neuroshima.log("Error: Weapon is jammed, cannot fire");
            throw new Error("Weapon is jammed");
        }

        const lastRoll = this.document.system.lastWeaponRoll || {};
        let distance = 0;
        let launcherTargetPoint = null;
        let targets = isLauncher ? [] : Array.from(game.user.targets ?? []);
        let targetUuids = targets.map(t => t.document.uuid);

        if (isLauncher) {
            // Launchers target a point, not an Actor. The projectile supplies
            // the grenade-like blast zones used for the placement preview.
            for (const token of game.user.targets ?? []) {
                token.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: true });
            }
            const actorSourceToken = this._getSourceToken();
            if (actorSourceToken) {
                const zones = launcherAmmunition?.bulletSequence?.[0]?.ammoSnapshot?.blastZones ?? [];
                const templateRadius = zones.length
                    ? Math.max(...zones.map(zone => Number(zone.radius) || 0))
                    : 0;
                await this.minimize();
                let targetData;
                try {
                    targetData = await this._waitForTarget({ templateRadius, pointOnly: true });
                } finally {
                    await this.maximize();
                }
                if (!targetData || targetData.cancelled) {
                    this._isRolling = false;
                    game.neuroshima.groupEnd();
                    return;
                }
                distance = Number(targetData.distance ?? 0);
                launcherTargetPoint = targetData.point ?? null;
            }
        }
        // Other weapons may target a token or a free point for distance.
        else if (targetUuids.length === 0) {
            const actorSourceToken = this._getSourceToken();
            if (actorSourceToken) {
                game.neuroshima.log("No active targets, switching to map selection mode");
                await this.minimize();
                const targetData = await this._waitForTarget();
                await this.maximize();

                if (targetData && !targetData.cancelled) {
                    game.neuroshima.log("Otrzymano dane z mapy:", targetData);
                    distance = targetData.distance || 0;

                    if (targetData.token) {
                        targetData.token.setTarget(true, { releaseOthers: true });
                        targets = [targetData.token];
                        targetUuids = targets.map(t => t.document.uuid);
                    }
                } else if (!targetData) {
                    game.neuroshima.log("Timeout wyboru celu — anulowanie rzutu");
                    this._isRolling = false;
                    game.neuroshima.groupEnd();
                    return;
                } else {
                    game.neuroshima.log("Target selection cancelled (RMB) — opening dialog without target");
                }
            } else {
                game.neuroshima.log("No actor token on scene — opening dialog without target (narrative mode)");
            }
        }
        // Detect distance for ranged/thrown weapons
        if (weapon.system.weaponType !== "melee") {
            const actorToken = this._getSourceToken();
            if (actorToken && targets.length > 0) {
                distance = game.neuroshima.NeuroshimaDice.measureDistance(actorToken, targets[0]);
                game.neuroshima.log(`Znaleziono aktywny target: ${targets[0].name}, dystans: ${distance}m`);
            }
        }

        game.neuroshima.log("Otwieranie dialogu rzutu z dystansem:", distance);
        game.neuroshima.groupEnd();

    // Melee weapon: initiate or continue a combat encounter when there is a target, pending attacker, or active duel
    if (weapon.system.weaponType === "melee") {
        // ── Chat-based melee (all modes) ─────────────────────────────────────
        const combatTypeSetting = game.settings.get("neuroshima", "meleeCombatType") || "default";
        const effectiveMode = combatTypeSetting === "default" ? "opposedPips" : combatTypeSetting;
        const { MeleeOpposedChat: MeleeRouter } = await import("../combat/combat.js");
        const routedMelee = await MeleeRouter.routeWeaponClick(
            this.document,
            weapon,
            targetUuids,
            effectiveMode
        );
        if (routedMelee.handled) {
            this._isRolling = false;
            return;
        }
        {
            const myUuidsCheck = [this.document.uuid];
            if (this.document.token) myUuidsCheck.push(this.document.token.uuid);

            // 1. Check actor flag (set on defender when attack is pending)
            const opposeFlag = this.document.getFlag("neuroshima", "oppose");
            if (opposeFlag?.messageId) {
                const pendingMsg = game.messages.get(opposeFlag.messageId);
                const opposeData = pendingMsg?.getFlag("neuroshima", "opposedChat");
                const hailData   = pendingMsg?.getFlag("neuroshima", "hailCard");
                if (hailData?.status === "pending") {
                    const { MeleeOpposedChat } = await import("../combat/combat.js");
                    await MeleeOpposedChat.hailDefendFromChat(opposeFlag.messageId);
                    this._isRolling = false;
                    return;
                }
                if (["pending", "awaitingDefender"].includes(opposeData?.status)) {
                    const syntheticPending = {
                        id: opposeData.defenderUuid,
                        attackerId: opposeData.attackerUuid,
                        attackerTokenUuid: opposeData.attackerTokenUuid,
                        defenderId: opposeData.defenderUuid,
                        mode: opposeData.mode,
                        opposedChatMessageId: opposeFlag.messageId
                    };
                    const { MeleeOpposedChat } = await import("../combat/combat.js");
                    await MeleeOpposedChat.openDefenseDialog(this.document, syntheticPending, weapon.id, weapon.isSynthetic ? weapon : null);
                    this._isRolling = false;
                    return;
                }
                // Stale flag — clean it up
                await this.document.unsetFlag("neuroshima", "oppose");
            }

            // 2. Fallback: combat pending (covers same-client scenarios without socket)
            const combatPendings = game.combat?.getFlag("neuroshima", "meleePendings") || {};
            const opposedPending = Object.values(combatPendings).find(p => {
                if (!p.active || !p.mode) return false;
                return myUuidsCheck.some(u => game.neuroshima.NeuroshimaMeleeCombat.isSameActor(p.defenderId, u));
            });
            if (opposedPending) {
                const pendingMsg = opposedPending.opposedChatMessageId
                    ? game.messages.get(opposedPending.opposedChatMessageId)
                    : null;
                const hailPendingData = pendingMsg?.getFlag("neuroshima", "hailCard");
                if (hailPendingData?.status === "pending") {
                    const { MeleeOpposedChat } = await import("../combat/combat.js");
                    await MeleeOpposedChat.hailDefendFromChat(opposedPending.opposedChatMessageId);
                    this._isRolling = false;
                    return;
                }
                const pendingMsgData = pendingMsg?.getFlag("neuroshima", "opposedChat");
                if (["pending", "awaitingDefender"].includes(pendingMsgData?.status)) {
                    const { MeleeOpposedChat } = await import("../combat/combat.js");
                    await MeleeOpposedChat.openDefenseDialog(this.document, opposedPending, weapon.id, weapon.isSynthetic ? weapon : null);
                    this._isRolling = false;
                    return;
                }
                // Stale entry — clean it up and fall through to start a new attack
                const { MeleeOpposedChat } = await import("../combat/combat.js");
                await MeleeOpposedChat._removePending(opposedPending.id ?? this.document.uuid);
            }

            // 3. No pending — initiate a new opposed attack against the current target
            const chatTargets = targetUuids.filter(uuid => !myUuidsCheck.includes(uuid));
            if (chatTargets.length > 0) {
                const { MeleeOpposedChat } = await import("../combat/combat.js");
                await MeleeOpposedChat.initiateAttack(this.document, weapon, chatTargets[0], effectiveMode);
                this._isRolling = false;
                return;
            }
            const dialog = new NeuroshimaWeaponRollDialog({
                actor: this.document,
                weapon,
                rollType: "melee",
                meleeAction: "attack",
                targets: [],
                lastRoll,
                isPoolRoll: true,
                onClose: () => { this._isRolling = false; }
            });
            await dialog.render(true);
            return;
        }
    }

        const dialog = new NeuroshimaWeaponRollDialog({
            actor: this.document,
            weapon,
            rollType: (isRanged || isThrown || isLauncher) ? "ranged" : "melee",
            targets: targetUuids,
            launcherTargetPoint,
            lastRoll: {
                ...lastRoll,
                // A point selected on the launcher's template is authoritative,
                // including a legitimate distance of zero.
                distance: isLauncher ? distance : (distance || lastRoll.distance)
            },
            onClose: () => { this._isRolling = false; }
        });
        await dialog.render(true);
    } catch (err) {
        game.neuroshima.log("Weapon roll interrupted or an error occurred:", err.message);
        ui.notifications.error(`Nie udało się rozpocząć rzutu bronią: ${err.message}`);
        this._isRolling = false;
        game.neuroshima.groupEnd();
    }
  }

  /**
   * Handle creating a new Item.
   */
  async _onCreateItem(event, target) {
    // If target is an icon or nested element, find the closest button/action element
    const actionElement = target.closest("[data-action]") || target;
    const type = actionElement.dataset.type;
    let location = actionElement.dataset.location || actionElement.dataset.locationKey;
    
    // Fallback: check if there's a parent location header to get location from
    if (!location && type === "wound") {
      const headerElement = actionElement.closest(".location-wounds-header");
      if (headerElement) {
        location = headerElement.dataset.location;
      }
    }
    
    game.neuroshima?.log("_onCreateItem", { 
      type, 
      location, 
      targetTag: target.tagName,
      actionElementTag: actionElement.tagName,
      target: actionElement.outerHTML.substring(0, 150)
    });
    
    // Default name based on type
    let label = game.i18n.localize(`NEUROSHIMA.Items.Type.${type.charAt(0).toUpperCase() + type.slice(1)}`);
    
    // Special case for Wound creation from the plus button
    if (type === "wound") {
        label = game.i18n.localize("NEUROSHIMA.Items.Type.Wound");
    }

    const itemData = {
      name: label || type,
      type: type,
      system: {}
    };

    if (actionElement.dataset.weaponType) {
      itemData.system.weaponType = actionElement.dataset.weaponType;
    }

    if (actionElement.dataset.diseaseType && type === "disease") {
      itemData.system.diseaseType = actionElement.dataset.diseaseType;
    }

    // Pre-fill location if creating wound from extended section
    if (location && type === "wound") {
      this._saveWoundsScroll();
      itemData.system.location = location;
      game.neuroshima?.log("_onCreateItem setting wound location", { location, itemData });
    }

    // Create the item - _onUpdate hook will handle selective rendering
    return this.document.createEmbeddedDocuments("Item", [itemData]);
  }

  /**
   * Handle configuring max HP for the actor.
   */
  async _onConfigureHP(event, target) {
    const actor = this.document;
    
    // Retrieve base multipliers or default to 1 crit (27 pts)
    const hpConfig = actor.getFlag("neuroshima", "hpConfig") || {
        critical: Math.floor((actor.system.hp?.max || 27) / 27) || 1,
        heavy: 0,
        light: 0,
        scratch: 0
    };

    const content = await foundry.applications.handlebars.renderTemplate("systems/neuroshima/templates/dialog/hp-config.hbs", hpConfig);

    const result = await foundry.applications.api.DialogV2.wait({
      window: { 
        title: game.i18n.localize("NEUROSHIMA.Dialog.MaxHP.Title"),
        position: { width: 320, height: "auto" }
      },
      content: content,
      buttons: [
        {
          action: "save",
          label: game.i18n.localize("NEUROSHIMA.Actions.Save"),
          default: true,
          callback: (event, button, dialog) => {
              const formData = new foundry.applications.ux.FormDataExtended(button.form).object;
              return {
                  critical: parseInt(formData.critical) || 0,
                  heavy: parseInt(formData.heavy) || 0,
                  light: parseInt(formData.light) || 0,
                  scratch: parseInt(formData.scratch) || 0
              };
          }
        },
        {
            action: "cancel",
            label: game.i18n.localize("NEUROSHIMA.Actions.Cancel")
        }
      ],
      classes: ["neuroshima", "dialog", "hp-config"]
    });

    if (result && typeof result === "object") {
      const maxHP = (result.critical * 27) + (result.heavy * 9) + (result.light * 3) + (result.scratch * 1);
      await actor.setFlag("neuroshima", "hpConfig", result);
      await actor.update({ "system.hp.max": Math.max(1, maxHP) });
    }
  }

  /**
   * Handle editing an owned Item.
   */
  async _onEditItem(event, target) {
    const li = target.closest("[data-item-id]");
    const item = this.document.items.get(li.dataset.itemId);
    return item.sheet.render(true);
  }

  /**
   * Handle deleting an owned Item.
   */
  async _onDeleteItem(event, target) {
    const li = target.closest("[data-item-id]");
    const item = this.document.items.get(li.dataset.itemId);
    if (!item) return;
    
    // Save scroll position for wounds list before deletion re-render
    if (item.type === "wound") {
      this._saveWoundsScroll();
    }

    if (["origin", "profession"].includes(item.type)) {
      const linkedTraitCopies = this.document.items.filter(i =>
        i.type === "trait" && i.getFlag?.("neuroshima", "traitSource")?.itemId === item.id
      );
      for (const t of linkedTraitCopies) await t.delete();
    }

    return item.delete();
  }

  /**
   * Handle toggling the equipped state of an owned Item.
   */
  async _onToggleEquipped(event, target) {
    const li = target.closest(".item");
    const item = this.document.items.get(li.dataset.itemId);
    if (!item || !item.isEquippable) return;
    const newEquipped = !item.system.equipped;
    await item.update({ "system.equipped": newEquipped });
  }

  async _onToggleJammed(event, target) {
    const unjamMinRole = game.settings.get("neuroshima", "unjamMinRole") ?? 4;
    if (!game.user.isGM && game.user.role < unjamMinRole) return;
    const li = target.closest(".item");
    const item = this.document.items.get(li.dataset.itemId);
    if (!item || !("jammed" in item.system)) return;
    if (!item.system.jammed) return;
    await item.update({ "system.jammed": false });
    if (this.document.type === "character") {
      await CONFIG.ChatMessage.documentClass.renderUnjam(this.document, item);
    }
  }

  async _onConsolidateMoney(event, target) {
    const actor = this.document;
    const moneyItems = actor.items.filter(i => i.type === "money").sort((a, b) => b.system.coinValue - a.system.coinValue);
    if (!moneyItems.length) return;
    const totalBaseUnits = moneyItems.reduce((sum, i) => sum + (i.system.quantity * i.system.coinValue), 0);
    let remaining = totalBaseUnits;
    const updates = [];
    for (const item of moneyItems) {
        const count = Math.floor(remaining / item.system.coinValue);
        remaining -= count * item.system.coinValue;
        updates.push({ _id: item.id, "system.quantity": count });
    }
    await actor.updateEmbeddedDocuments("Item", updates);
  }

  /**
   * Handle changing the quantity of an owned Item.
   */
  async _onAdjustFame(event, target) {
    event.preventDefault();
    const direction = event.button === 2 ? -1 : 1;
    // Adjust the stored value, not the prepared value after Active Effects;
    // otherwise clicking Fame would permanently bake an AE bonus into data.
    const current = this.document._source?.system?.fame ?? this.document.system.fame ?? 0;
    const newValue = Math.max(-40, Math.min(40, current + direction));
    return this.document.update({ "system.fame": newValue });
  }

  async _onRollReputation(event, target) {
    event.preventDefault();
    const { ReputationRollDialog } = await import("../apps/dialogs/reputation-roll-dialog.js");
    const dialog = new ReputationRollDialog({ actor: this.document });
    dialog.render(true);
  }

  async _onRollReputationItem(event, target) {
    event.preventDefault();
    const li = target.closest(".item");
    const itemId = li?.dataset.itemId ?? target.dataset.itemId;
    const item = this.document.items.get(itemId);
    if (!item || item.type !== "reputation") return;
    const { ReputationRollDialog } = await import("../apps/dialogs/reputation-roll-dialog.js");
    const dialog = new ReputationRollDialog({ actor: this.document, reputationItem: item });
    dialog.render(true);
  }

  /**
   * Change the stored value of an embedded reputation Item.
   *
   * Character reputation uses the shared attribute/skill XP dialogs. The Item
   * and actor XP log are updated as one logical operation and the Item is
   * rolled back if the actor update fails.
   */
  async _onChangeRepValue(event, input, item = null) {
    const itemId = item?.id ?? input?.dataset?.itemId;
    item ??= this.document.items.get(itemId);
    if (!item || item.type !== "reputation") return;

    const repMin = game.settings.get("neuroshima", "reputationMin") ?? 0;
    const repMax = game.settings.get("neuroshima", "reputationMax") ?? 20;
    const current = Number(item._source?.system?.value ?? item.system.value) || 0;
    const requested = Number(input?.value);
    if (!Number.isFinite(requested)) {
      if (input) input.value = current;
      return;
    }
    const newValue = Math.max(repMin, Math.min(repMax, Math.round(requested)));
    if (input) input.value = newValue;
    const points = newValue - current;
    if (points === 0) return;

    // Outside character sheets reputation remains an ordinary embedded Item.
    if (this.document.type !== "character") {
      return item.update({ "system.value": newValue });
    }

    if (this._reputationChangePending) {
      if (input) input.value = current;
      return;
    }
    this._reputationChangePending = true;

    try {
      const {
        applyXpEntry,
        normalizeReputationCost,
        showXpDialog,
        showXpRefundDialog
      } = await import("../helpers/xp.js");
      const unitCost = normalizeReputationCost(this.document.system.reputationCost);
      const total = Number(this.document.system.xp?.total) || 0;
      const spent = Number(this.document.system.xp?.spent) || 0;
      const currentXp = total - spent;
      const descriptionKey = points > 0
        ? "NEUROSHIMA.XP.Log.ReputationPurchase"
        : "NEUROSHIMA.XP.Refund.Reputation";
      const description = game.i18n.format(descriptionKey, {
        name: item.name,
        from: current,
        to: newValue,
        points: Math.abs(points)
      });
      const defaultCost = unitCost * Math.abs(points);
      const choice = points > 0
        ? await showXpDialog(defaultCost, description, currentXp)
        : await showXpRefundDialog(defaultCost, description, currentXp);
      if (choice === null) {
        if (input) input.value = current;
        return;
      }

      // The value may have changed while the confirmation dialog was open.
      const liveItem = this.document.items.get(item.id);
      const liveValue = Number(liveItem?._source?.system?.value ?? liveItem?.system.value) || 0;
      const enteredCost = Number(choice.cost) || 0;
      const cost = choice.free
        ? 0
        : points > 0
          ? Math.max(0, enteredCost)
          : Math.min(0, enteredCost);
      if (!liveItem || liveValue !== current) {
        if (input) input.value = liveValue;
        ui.notifications?.warn(game.i18n.localize("NEUROSHIMA.Reputation.ChangeStateChanged"));
        return;
      }
      const logDescription = choice.free && points > 0
        ? game.i18n.format("NEUROSHIMA.XP.Log.ReputationFree", {
          name: item.name,
          from: current,
          to: newValue,
          points: Math.abs(points)
        })
        : description;
      const actorUpdate = {};
      applyXpEntry(
        this.document,
        actorUpdate,
        cost,
        logDescription,
        current,
        "system.value",
        {
          operation: choice.free
            ? "reputationFree"
            : points > 0
              ? "reputation"
              : "reputationRefund",
          documentUuid: item.uuid
        }
      );

      await liveItem.update({ "system.value": newValue });
      try {
        await this.document.update(actorUpdate, { ns_skip_xp: true });
      } catch (error) {
        await liveItem.update({ "system.value": current });
        throw error;
      }
    } finally {
      this._reputationChangePending = false;
    }
  }

  async _onSortReputationItems(event, target) {
    event.preventDefault();
    this._repSortAsc = !(this._repSortAsc ?? false);
    const repItems = this.document.items.filter(i => i.type === "reputation");
    const reputationBonus = this.document.system?.reputationBonus ?? 0;
    const asc = this._repSortAsc;
    const sorted = [...repItems].sort((a, b) => {
      const av = (a.system?.value ?? 0) + reputationBonus;
      const bv = (b.system?.value ?? 0) + reputationBonus;
      return asc ? av - bv : bv - av;
    });
    const updates = sorted.map((item, idx) => ({ _id: item.id, sort: (idx + 1) * CONST.SORT_INTEGER_DENSITY }));
    return this.document.updateEmbeddedDocuments("Item", updates);
  }

  _initRepGripDrag(html) {
    const container = html.querySelector(".rep-items-section .inventory-items");
    if (!container) return;

    let dragSrc = null;

    const getWrap = (el) => el?.closest?.(".item-wrap[data-item-id]");

    container.querySelectorAll(".rep-grip-handle").forEach(handle => {
      const wrap = getWrap(handle);
      if (!wrap) return;

      handle.addEventListener("mousedown", () => {
        wrap.setAttribute("draggable", "false");
      });

      handle.addEventListener("dragstart", (ev) => {
        ev.stopPropagation();
        dragSrc = wrap;
        ev.dataTransfer.effectAllowed = "move";
        ev.dataTransfer.setData("text/plain", wrap.dataset.itemId);
        setTimeout(() => wrap.classList.add("rep-dragging"), 0);
      });

      handle.addEventListener("dragend", () => {
        wrap.setAttribute("draggable", "true");
        wrap.classList.remove("rep-dragging");
        container.querySelectorAll(".rep-drop-target").forEach(el => el.classList.remove("rep-drop-target"));
        dragSrc = null;
      });

      wrap.addEventListener("dragover", (ev) => {
        if (!dragSrc || dragSrc === wrap) return;
        ev.preventDefault();
        ev.dataTransfer.dropEffect = "move";
        container.querySelectorAll(".rep-drop-target").forEach(el => el.classList.remove("rep-drop-target"));
        wrap.classList.add("rep-drop-target");
      });

      wrap.addEventListener("drop", async (ev) => {
        if (!dragSrc || dragSrc === wrap) return;
        ev.preventDefault();
        ev.stopPropagation();

        wrap.classList.remove("rep-drop-target");

        const srcId = dragSrc.dataset.itemId;
        const tgtId = wrap.dataset.itemId;
        if (!srcId || !tgtId) return;

        const allWraps = [...container.querySelectorAll(".item-wrap[data-item-id]")];
        const srcIdx = allWraps.indexOf(dragSrc);
        const tgtIdx = allWraps.indexOf(wrap);

        const repItems = this.document.items.filter(i => i.type === "reputation");
        const orderedIds = allWraps.map(w => w.dataset.itemId).filter(id => repItems.some(i => i.id === id));

        const reordered = [...orderedIds];
        const [removed] = reordered.splice(srcIdx, 1);
        reordered.splice(tgtIdx, 0, removed);

        const updates = reordered.map((id, idx) => ({ _id: id, sort: (idx + 1) * CONST.SORT_INTEGER_DENSITY }));
        await this.document.updateEmbeddedDocuments("Item", updates);
      });
    });
  }

  async _onAdjustQuantity(event, target) {
    const direction = event.button === 2 ? -1 : 1;
    return this._onQuantityChange(event, target, direction);
  }

  async _onQuantityChange(event, target, direction) {
    const li = target.closest(".item");
    const item = this.document.items.get(li.dataset.itemId);
    if (!item || !("quantity" in item.system)) return;

    let amount = 1;
    if ((event.shiftKey) && (event.ctrlKey || event.metaKey)) amount = 1000;
    else if (event.ctrlKey || event.metaKey) amount = 100;
    else if (event.shiftKey) amount = 10;

    const newQuantity = Math.max(0, item.system.quantity + (amount * direction));
    return item.update({ "system.quantity": newQuantity });
  }

  /**
   * Organize skills into a structure easy to render in the template.
   */
  _prepareSkillGroups() {
    const groups = {};
    const skillConfig = NEUROSHIMA.skillConfiguration;
    const system = this.document.system;
    const actor = this.document;

    const skillKeys = [...new Set(
      Object.values(skillConfig)
        .flatMap(specializations => Object.values(specializations))
        .flat()
    )];
    const skillChanges = collectSkillEffectSources(actor, skillKeys);

    for (const [attrKey, specializations] of Object.entries(skillConfig)) {
      const attrConfig = NEUROSHIMA.attributes[attrKey];
      groups[attrKey] = {
        label: attrConfig.label,
        abbr: attrConfig.abbr,
        specializations: {}
      };

      for (const [specKey, skills] of Object.entries(specializations)) {
        groups[attrKey].specializations[specKey] = {
          label: `NEUROSHIMA.Specializations.${specKey}`,
          owned: system.specializations[specKey],
          skills: skills.map(skillKey => {
            const total = Number(system.skillTotals?.[skillKey] ?? system.skills[skillKey].value);
            const sources = skillChanges[skillKey] ?? [];
            const sourceTotal = sources
              .filter(source => source.signed !== false)
              .reduce((sum, source) => sum + Number(source.value ?? 0), 0);
            return {
              key: skillKey,
              label: `NEUROSHIMA.Skills.${skillKey}`,
              value: system.skills[skillKey].value,
              total,
              bonus: system.skillBonuses?.[skillKey] ?? 0,
              bonusTooltip: buildBreakdownTooltip({
                title: `NEUROSHIMA.Skills.${skillKey}`,
                baseValue: total - sourceTotal,
                sources,
                totalValue: total
              }),
              customLabel: system.skills[skillKey].label,
              isKnowledge: skillKey.startsWith("knowledge")
            };
          })
        };
      }
    }
    return groups;
  }

  /**
   * Public initiative roll method, called e.g. from the combat tracker.
   */
  async rollInitiative(options = {}) {
    if (options.isMelee) {
        return this._onRespondToOpposed(null, { dataset: { pendingId: options.pendingId } });
    }
    return this._rollSheetInitiative(options);
  }

  /**
   * Defender's response to a melee challenge — initiative roll and duel start.
   */
  async _onRespondToOpposed(event, target) {
      if (this._isRolling) return;
      
      const activeEncounterId = this.document.getFlag("neuroshima", "activeMeleeEncounter");
      if (activeEncounterId) {
          const { NeuroshimaMeleeCombat } = await import("../combat/combat.js");
          return NeuroshimaMeleeCombat.openMeleeApp(activeEncounterId);
      }

      const pendingId = target.dataset.pendingId;

      // ── Opposed-chat mode: check actor flag first, then combat pending ────
      const opposeFlag = this.document.getFlag("neuroshima", "oppose");
      if (opposeFlag?.messageId) {
          const pendingMsg = game.messages.get(opposeFlag.messageId);
          const opposeData = pendingMsg?.getFlag("neuroshima", "opposedChat");
          const hailData   = pendingMsg?.getFlag("neuroshima", "hailCard");
          if (hailData?.status === "pending") {
              const { MeleeOpposedChat } = await import("../combat/combat.js");
              await MeleeOpposedChat.hailDefendFromChat(opposeFlag.messageId);
              return;
          }
          if (["pending", "awaitingDefender"].includes(opposeData?.status)) {
              const syntheticPending = {
                  id: opposeData.defenderUuid,
                  attackerId: opposeData.attackerUuid,
                  attackerTokenUuid: opposeData.attackerTokenUuid,
                  defenderId: opposeData.defenderUuid,
                  mode: opposeData.mode,
                  opposedChatMessageId: opposeFlag.messageId
              };
              const { MeleeOpposedChat } = await import("../combat/combat.js");
              await MeleeOpposedChat.openDefenseDialog(this.document, syntheticPending);
              return;
          }
          await this.document.unsetFlag("neuroshima", "oppose");
      }
      // Fallback: combat pending with mode
      const combat = game.combat;
      const pendings = combat?.getFlag("neuroshima", "meleePendings") || {};
      const pending = Object.values(pendings).find(p => (p.id === pendingId || p.defenderId === pendingId) && p.mode);
      if (pending) {
          const pendingMsg = pending.opposedChatMessageId ? game.messages.get(pending.opposedChatMessageId) : null;
          const hailPendingData = pendingMsg?.getFlag("neuroshima", "hailCard");
          if (hailPendingData?.status === "pending") {
              const { MeleeOpposedChat } = await import("../combat/combat.js");
              await MeleeOpposedChat.hailDefendFromChat(pending.opposedChatMessageId);
              return;
          }
          const { MeleeOpposedChat } = await import("../combat/combat.js");
          await MeleeOpposedChat.openDefenseDialog(this.document, pending);
          return;
      }
      // ── End opposed-chat branch ──────────────────────────────────────────

      this._isRolling = true;
      const { NeuroshimaInitiativeRollDialog } = await import("../apps/dialogs/initiative-roll-dialog.js");
      const dialog = new NeuroshimaInitiativeRollDialog({
          actor: this.document,
          isMelee: true,
          meleeMode: "respond",
          pendingId,
          onRoll: async (result) => {
              
              const { NeuroshimaMeleeCombat } = await import("../combat/combat.js");
              await NeuroshimaMeleeCombat.respondToMeleePending(
                  pendingId,
                  Number(result.initiative ?? result.successPoints)
              );
              
              this._isRolling = false;
              return result;
          },
          onClose: () => { this._isRolling = false; }
      });
      await dialog.render(true);
  }

  /**
   * Cancels a pending melee challenge.
   */
  async _onDismissOpposed(event, target) {
      if (event) event.stopPropagation();
      const pendingId = target.dataset.pendingId;

      let messageId = null;
      const combat = game.combat;
      if (combat) {
        const pendingKey = pendingId.replace(/\./g, "-");
        const pendings = combat.getFlag("neuroshima", "meleePendings") || {};
        messageId = pendings[pendingKey]?.opposedChatMessageId;
      }
      if (!messageId) {
        const defDoc = fromUuidSync(pendingId);
        const defActor = defDoc?.actor ?? defDoc;
        messageId = defActor?.getFlag("neuroshima", "oppose")?.messageId;
      }

      const { MeleeOpposedChat } = await import("../combat/combat.js");

      if (messageId) {
        const msg = game.messages.get(messageId);
        const chatData = msg?.getFlag("neuroshima", "opposedChat");
        if (["pending", "awaitingDefender"].includes(chatData?.status)) {
          await MeleeOpposedChat._setChatFlag(msg, "opposedChat", { ...chatData, status: "cancelled" });
        }
      }

      const { NeuroshimaMeleeCombat } = await import("../combat/combat.js");
      await NeuroshimaMeleeCombat.dismissMeleePending(pendingId);

      await MeleeOpposedChat._unsetDefenderFlag(pendingId);

      this.render(false);
  }

  /**
   * Shows the patient card in chat.
   */
  async _onShowPatientCard(event) {
    event.preventDefault();
    game.neuroshima.log("Showing patient card for:", this.actor.name);
    
    await game.neuroshima.NeuroshimaChatMessage.renderPatientCard(this.actor);
  }

  /**
   * Sends a healing request to a medic.
   */
  async _onRequestHealing(event) {
    event.preventDefault();
    await NeuroshimaActorSheet.requestHealingFor(this.actor);
  }

  /**
   * Central entry point for the healing request pipeline.
   * Called both from the actor sheet button and from the players panel button.
   *
   * @param {Actor} patientActor - The patient actor.
   */
  static async requestHealingFor(patientActor) {
    if (!patientActor && !game.user.isGM) return;
    game.neuroshima.log("Requesting healing for:", patientActor?.name ?? "(GM selects actor)");

    const patientCardVersion = game.settings.get("neuroshima", "patientCardVersion");

    game.neuroshima.log("Showing medic selection dialog");

    // Other active users with a character or GM status
    const otherMedics = game.users
      .filter(u => u.active && u !== game.user)
      .filter(u => u.character || u.isGM)
      .filter(u => !patientActor || !u.character || u.character.id !== patientActor.id);

    // Include the current user if they have a character (self-healing)
    const selfEntry = (game.user.character) ? [game.user] : [];

    const possibleMedics = [...selfEntry, ...otherMedics];

    if (possibleMedics.length === 0) {
      ui.notifications.warn(game.i18n.localize("NEUROSHIMA.HealingRequest.NoMedicsAvailable"));
      return;
    }

    // Fast-path preselection: if a single token is selected on the canvas, preselect its owner
    let preselectedUserId = null;
    const controlled = canvas?.tokens?.controlled ?? [];
    if (controlled.length === 1 && patientActor) {
      const tokenActor = controlled[0].actor;
      if (tokenActor && tokenActor.id !== patientActor.id) {
        const tokenOwner = otherMedics.find(u => u.character?.id === tokenActor.id);
        if (tokenOwner) {
          preselectedUserId = tokenOwner.id;
          game.neuroshima.log("Fast-path preselect: token medyka", tokenActor.name);
        }
      }
    }

    const usersData = possibleMedics.map(u => ({
      id: u.id,
      label: u === game.user
        ? `${u.character.name} (${game.i18n.localize("NEUROSHIMA.HealingRequest.Self")})`
        : u.character ? `${u.character.name} (${u.name})` : u.name,
      isGM: u.isGM,
      isSelected: u.id === preselectedUserId
    }));

    const showPatientSelect = !patientActor && game.user.isGM;
    const template = "systems/neuroshima/templates/dialog/healing-request-dialog.hbs";
    const content = await foundry.applications.handlebars.renderTemplate(template, {
      users: usersData,
      showPatientSelect,
      isGM: game.user.isGM,
      patientImg: patientActor?.img ?? null,
      patientName: patientActor?.name ?? null
    });

    const result = await foundry.applications.api.DialogV2.wait({
      window: {
        title: game.i18n.localize("NEUROSHIMA.HealingRequest.SelectMedic"),
        classes: ["neuroshima", "healing-request-dialog"]
      },
      content,
      render: (event, html) => {
        let setupDone = false;

        const _resolveRoot = (ev, h) => {
          if (isElement(h)) return h;
          if (isElement(h?.[0])) return h[0];
          if (isElement(h?.element)) return h.element;
          if (isElement(ev?.element)) return ev.element;
          if (isElement(ev?.currentTarget)) return ev.currentTarget;
          return document.querySelector(".healing-request-dialog") ?? null;
        };

        const _setup = (root) => {
          if (setupDone) return;
          if (!root) return;
          const userSelect = root.querySelector("#ns-medic-user-select");
          if (!userSelect) return;
          setupDone = true;

          const gmSection = root.querySelector("#ns-gm-actor-section");
          const dropZone = root.querySelector("#ns-actor-drop-zone");
          const preview = root.querySelector("#ns-actor-preview");
          const patientDropZone = root.querySelector("#ns-patient-drop-zone");
          const patientPreview = root.querySelector("#ns-patient-preview");

          const setActorPreview = (zone, previewEl, actor) => {
            zone.dataset.actorUuid = actor.uuid;
            if (previewEl) {
              previewEl.innerHTML = `
                <div class="flexcol" style="align-items:center;gap:4px;">
                  <img src="${actor.img}" style="width:52px;height:52px;border-radius:4px;object-fit:cover;" />
                  <span>${actor.name}</span>
                </div>`;
            }
          };

          const attachDropZone = (zone, previewEl) => {
            if (zone.dataset.nsSetup) return;
            zone.dataset.nsSetup = "1";
            let dragCounter = 0;
            zone.addEventListener("dragover", e => e.preventDefault());
            zone.addEventListener("dragenter", e => { e.preventDefault(); dragCounter++; zone.classList.add("drag-over"); });
            zone.addEventListener("dragleave", () => { dragCounter = Math.max(0, dragCounter - 1); if (dragCounter === 0) zone.classList.remove("drag-over"); });
            zone.addEventListener("drop", async e => {
              e.preventDefault();
              dragCounter = 0;
              zone.classList.remove("drag-over");
              let data;
              try { data = JSON.parse(e.dataTransfer.getData("text/plain")); } catch { return; }
              if (data.type !== "Actor" && data.type !== "Token") return;
              const doc = await fromUuid(data.uuid);
              const actor = doc?.actor ?? doc;
              if (actor) setActorPreview(zone, previewEl, actor);
            });
          };

          const attachPickToken = (btnId, zone, previewEl) => {
            root.querySelector(btnId)?.addEventListener("click", () => {
              const controlled = canvas?.tokens?.controlled ?? [];
              if (controlled.length !== 1) {
                ui.notifications.warn(game.i18n.localize("NEUROSHIMA.HealingRequest.SelectOneToken"));
                return;
              }
              const actor = controlled[0].actor;
              if (actor) setActorPreview(zone, previewEl, actor);
            });
          };

          const updateGMSection = () => {
            const uid = userSelect?.value;
            const u = game.users.get(uid);
            if (gmSection) gmSection.style.display = u?.isGM ? "" : "none";
          };

          userSelect.addEventListener("change", updateGMSection);
          updateGMSection();

          if (dropZone) {
            attachDropZone(dropZone, preview);
            attachPickToken("#ns-pick-medic-token", dropZone, preview);
          }
          if (patientDropZone) {
            attachDropZone(patientDropZone, patientPreview);
            attachPickToken("#ns-pick-patient-token", patientDropZone, patientPreview);
          }
        };

        _setup(_resolveRoot(event, html));

        requestAnimationFrame(() => {
          if (!setupDone) {
            _setup(_resolveRoot(event, html));
            if (!setupDone) {
              setTimeout(() => {
                if (!setupDone) _setup(document.querySelector(".healing-request-dialog"));
              }, 100);
            }
          }
        });
      },
      buttons: [
        {
          action: "confirm",
          label: game.i18n.localize("NEUROSHIMA.HealingRequest.SendRequest"),
          default: true,
          icon: "fas fa-check",
          callback: (event, button) => {
            const form = button.form;
            const patientActorUuid = form.querySelector("#ns-patient-drop-zone")?.dataset.actorUuid ?? null;
            const medicUserId = form.querySelector("#ns-medic-user-select")?.value;
            const medicUser = game.users.get(medicUserId);
            const medicActorUuid = medicUser?.isGM
              ? form.querySelector("#ns-actor-drop-zone")?.dataset.actorUuid ?? null
              : medicUser?.character?.uuid ?? null;
            const isPrivate = form.querySelector("#ns-private-healing")?.checked ?? false;
            return { patientActorUuid, medicUserId, medicActorUuid, isPrivate };
          }
        },
        {
          action: "cancel",
          label: game.i18n.localize("NEUROSHIMA.Dialog.Cancel"),
          icon: "fas fa-times",
          callback: () => null
        }
      ]
    });

    if (!result) return;

    const { patientActorUuid, medicUserId, medicActorUuid, isPrivate } = result;

    let resolvedPatientActor = patientActor;
    if (!resolvedPatientActor && patientActorUuid) {
      const doc = await fromUuid(patientActorUuid);
      resolvedPatientActor = doc?.actor ?? doc ?? null;
    }
    if (!resolvedPatientActor) {
      ui.notifications.warn(game.i18n.localize("NEUROSHIMA.HealingRequest.NoPatientSelected"));
      return;
    }

    const medicUser = game.users.get(medicUserId);
    if (!medicUser) {
      ui.notifications.error(game.i18n.localize("NEUROSHIMA.HealingRequest.MedicNotFound"));
      return;
    }
    try {
      const medicLabel = medicUser.character?.name ?? medicUser.name;
      game.neuroshima.log("Sending healing request", {
        patient: resolvedPatientActor.name,
        medic: medicLabel,
        isPrivate
      });

      if (medicUserId === game.user.id) {
        const { HealingApp } = await import("../apps/healing-app.js");
        const app = new HealingApp({
          patientRef: { uuid: resolvedPatientActor.uuid },
          medicRef: { uuid: medicActorUuid ?? game.user.character?.uuid },
          isPrivate: isPrivate ?? false
        });
        app.render(true);
      } else {
        const { NeuroshimaSocket } = await import("../helpers/foundry-compat.js");
        NeuroshimaSocket.executeAsUser("healingRequestPrompt", medicUserId, {
          patientUuid: resolvedPatientActor.uuid,
          patientName: resolvedPatientActor.name,
          patientPortrait: resolvedPatientActor.img,
          requesterUserId: game.user.id,
          medicActorUuid,
          isPrivate
        });

        ui.notifications.info(game.i18n.format("NEUROSHIMA.HealingRequest.RequestSent", {
          medic: medicLabel
        }));
      }
    } catch (err) {
      game.neuroshima.log("Error sending healing request:", err);
      ui.notifications.error(game.i18n.localize("NEUROSHIMA.HealingRequest.HealingFailed"));
    }
  }

  /**
   * Handle paper doll location selection in extended healing panel
   */
  _onPaperDollLocationSelect(event, hotspot) {
    const locationKey = hotspot.dataset.location;
    
    game.neuroshima?.log("_onPaperDollLocationSelect visually marking hotspot", { locationKey });
    
    // Remove selected class from all hotspots in the diagram
    this.element.querySelectorAll('.body-location-hotspot').forEach(hs => {
      hs.classList.remove('selected');
    });
    
    // Add selected class to the current hotspot
    hotspot.classList.add('selected');
    
    game.neuroshima?.log("Paper doll location selected visually", { location: locationKey });
  }

  /**
   * Handle the rest action.
   * @private
   */
  async _onRest(event, target) {
    const actor = this.document;
    const restData = await RestDialog.wait(actor);
    
    // Check if restData is valid and has expected properties
    if (restData && typeof restData === 'object' && restData.days !== undefined) {
      await CombatHelper.rest(actor, restData);
    }
  }

  async _onCreateEffect(event, target) {
    const effectData = {
      name: game.i18n.localize("NEUROSHIMA.Effects.NewEffect"),
      icon: "icons/svg/aura.svg",
      origin: this.document.uuid
    };
    const [effect] = await this.document.createEmbeddedDocuments("ActiveEffect", [effectData]);
    effect?.sheet.render(true);
  }

  _resolveEffect(target) {
    const row = target.closest(".effect-row");
    const id = row?.dataset.effectId;
    const itemId = row?.dataset.itemId;
    if (itemId) {
      const fromItem = this.document.items.get(itemId)?.effects.get(id) ?? null;
      if (fromItem) return fromItem;
      return this.document.effects.get(id) ?? null;
    }
    return this.document.effects.get(id) ?? null;
  }

  _resolveEffectForEdit(target) {
    const row = target.closest(".effect-row");
    const id = row?.dataset.effectId;
    const itemId = row?.dataset.itemId;
    if (itemId) {
      const actorEffect = this.document.effects.get(id);
      if (actorEffect?.getFlag("neuroshima", "fromEquipTransfer")) {
        const sourceId = actorEffect.getFlag("neuroshima", "sourceEffectId");
        const item = this.document.items.get(itemId);
        if (item) {
          if (sourceId) {
            const src = item.effects.get(sourceId);
            if (src) return src;
          }
          const byId = item.effects.get(id);
          if (byId) return byId;
        }
        return actorEffect;
      }
      const fromItem = this.document.items.get(itemId)?.effects.get(id) ?? null;
      if (fromItem) return fromItem;
      return actorEffect ?? this.document.effects.get(id) ?? null;
    }
    return this.document.effects.get(id) ?? null;
  }

  async _onEditEffect(event, target) {
    this._resolveEffectForEdit(target)?.sheet.render(true);
  }

  async _onDeleteEffect(event, target) {
    const row = target.closest("[data-effect-id]");
    if (row?.dataset.itemId) return;
    await this._resolveEffect(target)?.delete();
  }

  async _onToggleEffect(event, target) {
    const effect = this._resolveEffect(target);
    if (!effect) return;
    if (effect.getFlag("neuroshima", "enableScript")) {
      ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Effects.ScriptControlledWarn"));
      return;
    }
    await effect.update({ disabled: !effect.disabled });
  }

  async _onOpenSource(event, target) {
    const itemId = target.dataset.itemId;
    const item = this.document.items.get(itemId);
    item?.sheet.render(true);
  }

  async _onToggleCondition(event, target) {
    const key = target.dataset.conditionKey;
    const type = target.dataset.conditionType;
    if (!key) return;
    const actor = this.document;

    if (type === "boolean") {
      await actor.toggleStatusEffect(key, { active: !actor.hasCondition(key) });
    } else {
      if (event.button === 2 || event.type === "contextmenu") {
        await actor.removeCondition(key);
      } else {
        await actor.addCondition(key);
      }
    }
  }

  async _onAdjustConditionValue(event, target) {
    const key = target.dataset.conditionKey;
    const allowNegative = target.dataset.allowNegative === "true";
    if (!key) return;
    const actor = this.document;
    let val = parseInt(target.dataset.value ?? target.textContent, 10);
    if (isNaN(val)) val = 0;
    if (!allowNegative) val = Math.max(0, val);
    await actor.setConditionValue(key, val);
  }

  _prepareItemManualScripts(actor) {
    const map = {};
    for (const item of (actor.items ?? [])) {
      const scripts = [];
      for (const eff of (item.effects ?? [])) {
        if (eff.disabled) continue;
        const docType = eff.getFlag?.("neuroshima", "documentType") ?? "actor";
        const flags = eff.system?.scriptData ?? [];
        flags.forEach((s, idx) => {
          if (s.trigger === "manual") {
            const rawLabel = s.label || eff.name;
            const _modId = eff.getFlag?.("neuroshima", "fromModId") ?? null;
            const _modSnap = _modId ? (item?.system?.mods?.[_modId] ?? null) : null;
            const label = NeuroshimaScriptRunner._resolveItemRef(rawLabel, item, eff, _modSnap, _modId);
            scripts.push({
              itemId: item.id,
              effectId: eff.id,
              effectName: eff.name,
              scriptIndex: idx,
              label,
              isItemOnly: docType === "item"
            });
          }
        });
      }
      if (scripts.length) map[item.id] = scripts;
    }
    return map;
  }

  async _onInvokeItemScript(event, target) {
    const { itemId, effectId, scriptIndex } = target.dataset;
    const item = this.document.items.get(itemId);
    if (!item) return ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Scripts.NoActor"));
    const effect = item.effects.get(effectId);
    if (!effect) return;

    const actor = this.document;

    const { NeuroshimaScriptRunner } = await import("../apps/neuroshima-script-engine.js");
    await NeuroshimaScriptRunner.executeManual(actor, effect, Number(scriptIndex));
  }

  async _onRevertXpEntry(event, target) {
    if (!game.user.isGM) return;
    const entryId = target.dataset.entryId;
    if (!entryId) return;
    const { revertXpEntry } = await import("../helpers/xp.js");
    await revertXpEntry(this.document, entryId);
  }

  _onToggleSummary(event, target) {
    const wrap = target.closest(".item-wrap");
    const summary = wrap?.querySelector(".item-summary");
    if (!summary) return;
    summary.classList.toggle("collapsed");
    const chevron = wrap.querySelector(".item-summary-toggle i");
    if (chevron) chevron.classList.toggle("fa-chevron-down");
  }

  _onItemContextMenu(event, target) {
    const wrap = target.closest(".item-wrap");
    if (!wrap?.dataset.itemId) return;
    this._showItemContextMenu(event, wrap.dataset.itemId);
  }

  _showItemContextMenu(event, itemId) {
    const document = this.element?.ownerDocument ?? globalThis.document;
    const window = document.defaultView ?? globalThis.window;
    event.preventDefault();
    const item = this.document.items.get(itemId);
    if (!item) return;

    document.querySelectorAll('.ns-item-ctx-menu').forEach(el => el.remove());

    const isMagazine = item.type === 'magazine';
    const isContainer = item.type === 'container';
    const canGenerateMagazine = item.type === 'weapon'
      && ['ranged', 'launcher'].includes(item.system.weaponType);
    const menuItems = [
      { action: 'edit',      icon: 'fas fa-edit',    label: game.i18n.localize('Edit') },
      { action: 'post',      icon: 'fas fa-comment',  label: game.i18n.localize('NEUROSHIMA.ContextMenu.PostToChat') },
      { action: 'duplicate', icon: 'fas fa-copy',     label: game.i18n.localize('NEUROSHIMA.ContextMenu.Duplicate') },
    ];
    if (canGenerateMagazine) {
      menuItems.push({ action: 'generateMagazine', icon: 'fas fa-boxes-stacked', label: game.i18n.localize('NEUROSHIMA.ContextMenu.GenerateLoadedMagazine') });
    }
    if (isMagazine) {
      menuItems.push({ action: 'unload', icon: 'fas fa-eject', label: game.i18n.localize('NEUROSHIMA.Actions.Unload') });
    }
    if (isContainer && game.user.isGM) {
      const locked = item.system.locked;
      menuItems.push({ action: 'toggleLock', icon: locked ? 'fas fa-lock-open' : 'fas fa-lock', label: game.i18n.localize(locked ? 'NEUROSHIMA.Container.Unlock' : 'NEUROSHIMA.Container.Lock') });
    }
    menuItems.push({ action: 'delete', icon: 'fas fa-trash', label: game.i18n.localize('Delete') });

    const menu = (this.element?.ownerDocument ?? document).createElement('nav');
    menu.className = 'ns-item-ctx-menu context-menu themed theme-dark';
    menu.style.cssText = 'position:fixed;z-index:99999;';
    menu.innerHTML = `<menu class="context-items">${
      menuItems.map(m => `<li class="context-item" data-action="${m.action}"><i class="${m.icon} fa-fw"></i><span>${m.label}</span></li>`).join('')
    }</menu>`;
    document.body.appendChild(menu);

    const x = event.clientX;
    const y = event.clientY;
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    requestAnimationFrame(() => {
      const rect = menu.getBoundingClientRect();
      if (rect.right > window.innerWidth) menu.style.left = `${x - rect.width}px`;
      if (rect.bottom > window.innerHeight) menu.style.top = `${y - rect.height}px`;
    });

    menu.querySelectorAll('.context-item').forEach(li => {
      li.addEventListener('click', async (e) => {
        e.stopPropagation();
        const action = li.dataset.action;
        if (action === 'edit')           item.sheet.render(true);
        else if (action === 'post')      this._postItemToChat(itemId);
        else if (action === 'duplicate') item.clone({}, { save: true, parent: this.document });
        else if (action === 'generateMagazine') await createLoadedMagazineFromWeapon(this.document, item);
        else if (action === 'unload')    this._onUnloadMagazine(e, itemId);
        else if (action === 'toggleLock') item.update({ "system.locked": !item.system.locked });
        else if (action === 'delete')    item.deleteDialog();
        menu.remove();
      });
    });

    const sheetEl = this.element;
    const cleanup = () => {
      menu.remove();
      document.removeEventListener('click', onDocClick, { capture: true });
      document.removeEventListener('contextmenu', onDocContext, { capture: true });
      document.removeEventListener('keydown', onEscape);
    };
    const onDocClick = (e) => {
      if (menu.contains(e.target)) return;
      if (sheetEl && sheetEl.contains(e.target)) return;
      cleanup();
    };
    const onDocContext = (e) => {
      if (menu.contains(e.target)) return;
      if (sheetEl && sheetEl.contains(e.target)) return;
      cleanup();
    };
    const onEscape = (e) => {
      if (e.key === 'Escape') cleanup();
    };
    setTimeout(() => {
      document.addEventListener('click', onDocClick, { capture: true });
      document.addEventListener('contextmenu', onDocContext, { capture: true });
      document.addEventListener('keydown', onEscape);
    }, 0);
  }

  async _postItemToChat(itemId) {
    const item = this.document.items.get(itemId);
    if (!item) return;
    const { NeuroshimaChatMessage } = await import("../documents/chat-message.js");
    await NeuroshimaChatMessage.postItemToChat(item, { actor: this.document });
  }

  async _showItemCardLimitDialog() {
    const content = `
      <div class="neuroshima item-card-limit-dialog">
        <h4 class="item-card-limit-heading">${game.i18n.localize("NEUROSHIMA.ItemCard.LimitDialog.Label")}</h4>
        <div class="form-group">
          <div class="form-fields">
            <input type="number" name="limit" min="1" placeholder="∞" autofocus style="width:100%">
          </div>
        </div>
      </div>
    `;

    const result = await foundry.applications.api.DialogV2.wait({
      window: { title: game.i18n.localize("NEUROSHIMA.ItemCard.LimitDialog.Title") },
      content,
      buttons: [
        {
          action: "confirm",
          label: game.i18n.localize("NEUROSHIMA.ItemCard.LimitDialog.Confirm"),
          icon: "fas fa-check",
          default: true,
          callback: (event, button) => {
            const val = button.form.elements.limit.value.trim();
            return val ? parseInt(val) : null;
          }
        },
        {
          action: "cancel",
          label: game.i18n.localize("NEUROSHIMA.ItemCard.LimitDialog.Cancel"),
          icon: "fas fa-times",
          callback: () => "cancel"
        }
      ],
      classes: ["neuroshima"],
      rejectClose: false
    });

    return result;
  }

  _buildItemChatStats(item) {
    const loc = (key) => game.i18n.localize(key);
    const s = item.system;
    const stats = [];
    let armorRatings = null;
    let armorBoxStats = null;
    let magazineContents = null;
    let weight = null;
    let availability = null;
    let hasWeight = false;

    const dash = "—";

    const attrLabel = (key) => {
      const cfg = NEUROSHIMA?.attributes?.[key];
      return cfg ? loc(cfg.label) : (key || dash);
    };
    const skillLabel = (key) => {
      const k = `NEUROSHIMA.Skills.${key}`;
      const t = loc(k);
      return t !== k ? t : (key || dash);
    };

    if (s.weight !== undefined) {
      hasWeight = true;
      weight = s.weight ?? 0;
      availability = s.availability ?? null;
    }

    switch (item.type) {
      case "weapon": {
        const wType = s.weaponType ?? "melee";
        const wTypeLabel = loc(`NEUROSHIMA.Items.Fields.${wType.charAt(0).toUpperCase() + wType.slice(1)}`);
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.WeaponSubtype"), value: wTypeLabel || wType });
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.Attribute"), value: attrLabel(s.attribute) });
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.Skill"), value: skillLabel(s.skill) });
        if (wType === "melee") {
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.Damage"), value: `${s.damageMelee1 || dash} / ${s.damageMelee2 || dash} / ${s.damageMelee3 || dash}` });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.PiercingAbbr"), value: s.piercing ?? 0 });
        } else {
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.Caliber"), value: s.caliber || dash });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.Damage"), value: s.damage || dash });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.PiercingAbbr"), value: s.piercing ?? 0 });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.FireRateAbbr"), value: s.fireRate ?? 0 });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.Capacity"), value: s.capacity ?? 0 });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.JammingAbbr"), value: s.jamming ?? 20 });
        }
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.RequiredBuild"), value: s.requiredBuild ?? 0 });
        if (s.attackBonus !== 0) stats.push({ label: loc("NEUROSHIMA.Items.Fields.AttackBonusAbbr"), value: (s.attackBonus > 0 ? "+" : "") + s.attackBonus });
        if (s.defenseBonus !== 0) stats.push({ label: loc("NEUROSHIMA.Items.Fields.DefenseBonusAbbr"), value: (s.defenseBonus > 0 ? "+" : "") + s.defenseBonus });
        break;
      }
      case "armor": {
        const locKeys = [
          { key: "head",     abbr: "HeadAbbr" },
          { key: "torso",    abbr: "TorsoAbbr" },
          { key: "leftArm",  abbr: "LeftArmAbbr" },
          { key: "rightArm", abbr: "RightArmAbbr" },
          { key: "leftLeg",  abbr: "LeftLegAbbr" },
          { key: "rightLeg", abbr: "RightLegAbbr" }
        ];
        armorRatings = locKeys.map(({ key, abbr }) => ({
          label: loc(`NEUROSHIMA.Items.Fields.${abbr}`),
          value: s.armor?.ratings?.[key] ?? 0
        }));
        const dur = (s.armor?.durability ?? 0) - (s.armor?.durabilityDamage ?? 0);
        armorBoxStats = [
          { label: loc("NEUROSHIMA.Items.Fields.DurabilityAbbr"), value: `${dur} / ${s.armor?.durability ?? 0}` },
          { label: loc("NEUROSHIMA.Items.Fields.RequiredBuild"), value: s.armor?.requiredBuild ?? 0 },
          { label: loc("NEUROSHIMA.Items.Fields.ArmorPenalty"), value: s.armor?.penalty ?? 0 }
        ];
        break;
      }
      case "gear": {
        if (s.cost > 0) stats.push({ label: loc("NEUROSHIMA.Items.Fields.Cost"), value: s.cost });
        if (s.quantity !== undefined) stats.push({ label: loc("NEUROSHIMA.Items.Fields.Quantity"), value: s.quantity });
        break;
      }
      case "ammo": {
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.Caliber"), value: s.caliber || dash });
        if (s.isOverride) {
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.Damage"), value: s.damage || dash });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.PiercingAbbr"), value: s.piercing ?? 0 });
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.JammingAbbr"), value: s.jamming ?? 20 });
        }
        if (s.isPellet) {
          stats.push({ label: loc("NEUROSHIMA.Items.Fields.PelletCount"), value: s.pelletCount });
        }
        if (s.quantity !== undefined) stats.push({ label: loc("NEUROSHIMA.Items.Fields.Quantity"), value: s.quantity });
        break;
      }
      case "magazine": {
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.Caliber"), value: s.caliber || dash });
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.Capacity"), value: `${s.totalCount ?? 0} / ${s.capacity ?? 0}` });
        magazineContents = (s.contents || []).filter(c => c.quantity > 0).map(c => ({ name: c.name || dash, quantity: c.quantity }));
        break;
      }
      case "money": {
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.CoinValue"), value: s.coinValue });
        stats.push({ label: loc("NEUROSHIMA.Items.Fields.Quantity"), value: s.quantity });
        break;
      }
      case "reputation": {
        stats.push({ label: loc("NEUROSHIMA.Reputation.Value"), value: s.value });
        break;
      }
      case "beast-ability": {
        const activities = beastActivities(item);
        if (activities.length === 0) {
          stats.push({ label: loc("NEUROSHIMA.BeastAction.Activities"), value: "—" });
        } else {
          for (const act of activities) {
            const actName = act.name || "?";
            if (act.costType === "success") {
              stats.push({ label: actName, value: `${act.successCost}s` + (act.damage ? ` → ${act.damage}` : "") });
            } else {
              stats.push({ label: actName, value: `${act.segmentCost}seg` + (act.damage ? ` → ${act.damage}` : "") });
            }
          }
        }
        break;
      }
      case "vehicleMod":
      case "vehicle-mod": {
        if (s.category) {
          const catKey = `NEUROSHIMA.VehicleMod.Categories.${s.category.charAt(0).toUpperCase() + s.category.slice(1)}`;
          stats.push({ label: loc("NEUROSHIMA.VehicleMod.Category"), value: loc(catKey) });
        }
        if (s.installDifficulty) {
          const diffCfg = NEUROSHIMA?.difficulties?.[s.installDifficulty];
          stats.push({ label: loc("NEUROSHIMA.VehicleMod.InstallDifficulty"), value: diffCfg ? loc(diffCfg.label) : s.installDifficulty });
        }
        break;
      }
      default:
        break;
    }

    return { stats, armorRatings, armorBoxStats, magazineContents, weight, availability, hasWeight };
  }

  async _onPostItemToChat(event, target) {
    const wrap = target.closest(".item-wrap");
    await this._postItemToChat(wrap?.dataset.itemId);
  }

  async _onTakeFromContainer(event, target) {
    const actor = this.document;
    const childItemId = target.dataset.itemId ?? target.closest("[data-item-id]")?.dataset.itemId;
    if (!childItemId) return;
    const childItem = actor.items.get(childItemId);
    if (!childItem || !childItem.getFlag("neuroshima", "containerId")) return;
    await childItem.unsetFlag("neuroshima", "containerId");
  }
}
