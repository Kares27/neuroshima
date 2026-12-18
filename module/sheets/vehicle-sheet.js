import { collectAttributeEffectSources, buildBreakdownTooltip } from "../helpers/rolls.js";
import { effectDurationLabel, isTemporaryEffect, effectChanges } from "../helpers/foundry-compat.js";
import { getArmorRating, getVehicleDamageTypes, getVehicleModSources, createLoadedMagazineFromWeapon, crewMemberData, crewMemberMatches, resolveCrewActor } from "../helpers/item-helper.js";
import { NEUROSHIMA } from "../config.js";
import { getConditions } from "../apps/config/condition-config.js";
import { NeuroshimaBaseActorSheet } from "./actor-sheet-base.js";


/**
 * Actor sheet for Vehicle actors (cars, bikes, trucks, etc.).
 */
export class NeuroshimaVehicleSheet extends NeuroshimaBaseActorSheet {
  /** @override */
  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["neuroshima", "sheet", "actor", "actor-vehicle"],
    position: { width: 680, height: 750 },
    window: { title: "NEUROSHIMA.Sheet.ActorVehicle", resizable: true },
    form: { submitOnChange: true, submitOnClose: true, submitOnUnfocus: true },
    actions: {
      editImage: async function(event, target) {
        const fp = new foundry.applications.apps.FilePicker.implementation({ type: "image", callback: src => this.document.update({ img: src }) });
        fp.browse(this.document.img);
      },
      rollWeapon: async function(event, target) {
        const itemId = target.dataset.itemId;
        const item   = this.document.items.get(itemId);
        if (!item) return;
        const vehicle = this.document;

        const { VehicleCrewSelectDialog } = await import("../apps/dialogs/vehicle-crew-select-dialog.js");
        const crewDialog = new VehicleCrewSelectDialog({
          vehicle,
          weapon: item,
          onSelect: async (crewActor) => {
            try {
              await this._rollCrewWeapon(item, crewActor);
            } catch (error) {
              console.error("Neuroshima | Vehicle weapon dialog failed", error);
              ui.notifications.error(game.i18n.format("NEUROSHIMA.Notifications.WeaponRollFailed", { error: error.message }));
            }
          }
        });
        await crewDialog.render(true);
      },
      createItem:  async function(event, target) {
        const type = target.dataset.type || "weapon";
        const typeKey = type.charAt(0).toUpperCase() + type.slice(1);
        const name = game.i18n.localize(`NEUROSHIMA.Items.Type.${typeKey}`) || game.i18n.localize("NEUROSHIMA.NewItem");
        await this.document.createEmbeddedDocuments("Item", [{ name, type }]);
      },
      editItem:    async function(event, target) { const id = target.dataset.itemId || target.closest("[data-item-id]")?.dataset.itemId; this.document.items.get(id)?.sheet.render(true); },
      deleteItem:  async function(event, target) { const id = target.dataset.itemId || target.closest("[data-item-id]")?.dataset.itemId; await this.document.items.get(id)?.delete(); },
      editCrewMember: async function(event, target) {
        const actor = await resolveCrewActor(target.dataset);
        if (actor) actor.sheet.render(true);
      },
      removeCrew: async function(event, target) {
        const identity = target.dataset;
        const crewMembers = this.document.system.crewMembers
          .map(crewMemberData)
          .filter(member => !crewMemberMatches(member, identity));
        await this.document.update({ "system.crewMembers": crewMembers });
      },
      toggleCrewExposed: async function(event, target) {
        const crewMembers = foundry.utils.deepClone(this.document.system.crewMembers.map(m => m.toObject?.() ?? m));
        const member = crewMembers.find(m => crewMemberMatches(m, target.dataset));
        if (member) {
          member.exposed = !member.exposed;
          await this.document.update({ "system.crewMembers": crewMembers });
        }
      },
      setCrewRole: async function(event, target) {
        const role = target.value;
        const crewMembers = foundry.utils.deepClone(this.document.system.crewMembers.map(m => m.toObject?.() ?? m));
        const member = crewMembers.find(m => crewMemberMatches(m, target.dataset));
        if (member) {
          member.role = role;
          await this.document.update({ "system.crewMembers": crewMembers });
        }
      },
      toggleEquipped: async function(event, target) {
        const item = this.document.items.get(target.dataset.itemId);
        if (this.isEditable && item?.isEquippable) {
          await item.update({ "system.equipped": !item.system.equipped });
        }
      },
      rollDurability: async function(event, target) {
        const vehicle = this.document;
        const durStat = vehicle.getAttributeTotal("durability");
        const label   = game.i18n.localize(NEUROSHIMA.vehicleAttributes.durability.label);
        return NeuroshimaVehicleSheet._showRollDialog({ stat: durStat, skill: 0, label, actor: vehicle, isSkill: false });
      },
      modifyDurability: async function(event, target) {
        const itemId  = target.dataset.itemId;
        const item    = this.document.items.get(itemId);
        if (!item || item.type !== "armor") return;
        const isRight   = event.type === "contextmenu";
        const current   = item.system.armor?.durabilityDamage || 0;
        const max       = item.system.armor?.durability || 0;
        const newDamage = Math.clamp(isRight ? current + 1 : current - 1, 0, max);
        if (newDamage !== current) await item.update({ "system.armor.durabilityDamage": newDamage });
      },
      modifyAP: async function(event, target) {
        const itemId   = target.dataset.itemId;
        const location = target.dataset.location;
        const item     = this.document.items.get(itemId);
        if (!item || item.type !== "armor" || !location) return;
        const isRight   = event.type === "contextmenu";
        const current   = item.system.armor?.damage?.[location] || 0;
        const max       = item.system.armor?.ratings?.[location] || 0;
        const newDamage = Math.clamp(isRight ? current + 1 : current - 1, 0, max);
        if (newDamage !== current) await item.update({ [`system.armor.damage.${location}`]: newDamage });
      },
      toggleHealing: async function(event, target) {
        const item = this.document.items.get(target.closest("[data-item-id]")?.dataset.itemId);
        if (item) await item.update({ "system.isHealing": !item.system.isHealing });
      },

      createEffect: async function(event, target) {
        const [effect] = await this.document.createEmbeddedDocuments("ActiveEffect", [{
          name: game.i18n.localize("NEUROSHIMA.Effects.NewEffect"),
          icon: "icons/svg/aura.svg",
          origin: this.document.uuid
        }]);
        effect?.sheet.render(true);
      },

      editEffect: async function(event, target) {
        const row = target.closest(".effect-row");
        const id = row?.dataset.effectId;
        const itemId = row?.dataset.itemId;
        const effect = itemId
          ? this.document.items.get(itemId)?.effects.get(id)
          : this.document.effects.get(id);
        effect?.sheet.render(true);
      },

      deleteEffect: async function(event, target) {
        const row = target.closest(".effect-row");
        if (row?.dataset.itemId) return;
        const id = row?.dataset.effectId;
        await this.document.effects.get(id)?.delete();
      },

      toggleEffect: async function(event, target) {
        const row = target.closest(".effect-row");
        const id = row?.dataset.effectId;
        const itemId = row?.dataset.itemId;
        const effect = itemId
          ? this.document.items.get(itemId)?.effects.get(id)
          : this.document.effects.get(id);
        if (effect) await effect.update({ disabled: !effect.disabled });
      },

      openSource: async function(event, target) {
        const itemId = target.dataset.itemId;
        this.document.items.get(itemId)?.sheet.render(true);
      },

      invokeItemScript: async function(event, target) {
        const { itemId, effectId, scriptIndex } = target.dataset;
        const item = this.document.items.get(itemId);
        if (!item) return;
        const effect = item.effects.get(effectId);
        if (!effect) return;
        const { NeuroshimaScriptRunner } = await import("../apps/neuroshima-script-engine.js");
        await NeuroshimaScriptRunner.executeManual(this.document, effect, Number(scriptIndex));
      },
      invokeEffectScript: NeuroshimaBaseActorSheet.prototype._onInvokeEffectScript,
      toggleGearCategory: NeuroshimaBaseActorSheet.prototype._onToggleGearCategory,

      toggleCondition: async function(event, target) {
        const key  = target.dataset.conditionKey;
        const type = target.dataset.conditionType;
        if (!key) return;
        if (type === "boolean") {
          await this.document.toggleStatusEffect(key, { active: !this.document.hasCondition(key) });
        } else {
          if (event.button === 2 || event.type === "contextmenu") {
            await this.document.removeCondition(key);
          } else {
            await this.document.addCondition(key);
          }
        }
      },

      adjustConditionValue: async function(event, target) {
        const key = target.dataset.conditionKey;
        const allowNegative = target.dataset.allowNegative === "true";
        if (!key) return;
        const actor = this.document;
        let val = parseInt(target.value, 10);
        if (isNaN(val)) val = 0;
        if (!allowNegative) val = Math.max(0, val);
        await actor.setConditionValue(key, val);
      },

      adjustQuantity: async function(event, target) {
        const direction = event.button === 2 ? -1 : 1;
        const el = target.closest("[data-item-id]");
        const item = this.document.items.get(el?.dataset.itemId);
        if (!item || !("quantity" in item.system)) return;
        let amount = 1;
        if ((event.shiftKey) && (event.ctrlKey || event.metaKey)) amount = 1000;
        else if (event.ctrlKey || event.metaKey) amount = 100;
        else if (event.shiftKey) amount = 10;
        const newQuantity = Math.max(0, item.system.quantity + (amount * direction));
        await item.update({ "system.quantity": newQuantity });
      },

      consolidateMoney: async function(event, target) {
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
      },

      toggleSummary: function(event, target) {
        const wrap = target.closest(".item-wrap");
        const summary = wrap?.querySelector(".item-summary");
        if (!summary) return;
        summary.classList.toggle("collapsed");
      },

      itemContextMenu: function(event, target) {
        const wrap = target.closest(".item-wrap");
        if (!wrap?.dataset.itemId) return;
        this._showItemContextMenu(event, wrap.dataset.itemId);
      }
    },
    dragDrop: [{ dragSelector: ".item[data-item-id]", dropSelector: "form" }]
  };

  /** @override */
  static TABS = {
    primary: {
      tabs: [
        { id: "crew",      group: "primary", label: "NEUROSHIMA.Tabs.Crew" },
        { id: "mods",      group: "primary", label: "NEUROSHIMA.Tabs.Attributes" },
        { id: "combat",    group: "primary", label: "NEUROSHIMA.Tabs.Combat" },
        { id: "equipment", group: "primary", label: "NEUROSHIMA.Tabs.Inventory" },
        { id: "effects",   group: "primary", label: "NEUROSHIMA.Tabs.Effects" },
        { id: "notes",     group: "primary", label: "NEUROSHIMA.Tabs.Notes" }
      ],
      initial: "crew"
    }
  };

  /** @override */
  static PARTS = {
    header:    { template: "systems/neuroshima/templates/actors/vehicle/parts/vehicle-header.hbs" },
    tabs:      { template: "templates/generic/tab-navigation.hbs" },
    crew:      { template: "systems/neuroshima/templates/actors/vehicle/parts/vehicle-crew.hbs", scrollable: [""] },
    mods:      { template: "systems/neuroshima/templates/actors/vehicle/parts/vehicle-mods.hbs", scrollable: ["", ".vehicle-mods-list"] },
    combat:    { template: "systems/neuroshima/templates/actors/vehicle/parts/vehicle-combat.hbs", scrollable: ["", ".vehicle-resistance-list"] },
    equipment: { template: "systems/neuroshima/templates/actors/vehicle/parts/vehicle-equipment.hbs", scrollable: [""] },
    effects:   { template: "systems/neuroshima/templates/actors/parts/actor-effects.hbs", scrollable: [""] },
    notes:     { template: "systems/neuroshima/templates/actors/actor/parts/actor-notes.hbs" }
  };

  /** @override */
  async _prepareContext(options) {
    if (!this.tabGroups.primary) {
      this.tabGroups.primary = this.constructor.TABS.primary.initial;
    }

    const context = await super._prepareContext(options);
    const actor   = this.document;
    const system  = actor.system;

    context.actor    = actor;
    context.system   = system;
    context.config   = NEUROSHIMA;
    context.tabs     = this._getTabs();
    context.owner    = actor.isOwner;
    context.editable = this.isEditable;
    context.isGM     = game.user.isGM;
    this._applyPermissionRestrictions(context);

    const source = actor._source.system;
    const vehicleAttributes = NEUROSHIMA.vehicleAttributes;
    const effectsByAttribute = collectAttributeEffectSources(actor, Object.keys(vehicleAttributes));
    const effectOperators = { multiply: "×", override: "=", downgrade: "≤", upgrade: "≥" };
    context.vehicleAttributes = Object.entries(vehicleAttributes).map(([key, { label }]) => {
      const base = source.attributes?.[key] ?? 0;
      const modifier = source.modifiers?.[key] ?? 0;
      const total = actor.getAttributeTotal(key);
      const effects = effectsByAttribute[key].map(effect => {
        const operator = effectOperators[effect.mode];
        return operator ? { ...effect, value: `${operator} ${effect.value}` } : effect;
      });
      if (modifier !== 0) effects.unshift({ label: "NEUROSHIMA.Attributes.Modifier", value: modifier });
      const installed = getVehicleModSources(actor, mod => mod.attributeDeltas?.[key]);
      const tooltip = buildBreakdownTooltip({ title: label, baseValue: base, sources: [...effects, ...installed], totalValue: total });
      return { key, label, base, modifier, total, tooltip };
    });
    context.vehicleMovementTypes  = NEUROSHIMA.vehicleMovementTypes;
    context.vehicleCrewPositions  = NEUROSHIMA.vehicleCrewPositions;
    context.vehicleDamageTypes    = getVehicleDamageTypes();
    context.vehicleGrazeDamageTypes = getVehicleDamageTypes("VD");

    context.crewMembers = await Promise.all((system.crewMembers ?? []).map(async (m) => {
      const raw = crewMemberData(m);
      const crewActor = await resolveCrewActor(raw);
      return {
        actorId: raw.actorId,
        actorUuid: raw.actorUuid ?? crewActor?.uuid ?? "",
        role:    raw.role,
        exposed: raw.exposed,
        name:    crewActor?.name ?? game.i18n.localize("NEUROSHIMA.Unknown"),
        img:     crewActor?.img  ?? "icons/svg/mystery-man.svg",
        roleOptions: Object.entries(NEUROSHIMA.vehicleCrewPositions).map(([key, label]) => ({
          value:    key,
          label:    game.i18n.localize(label),
          selected: raw.role === key
        }))
      };
    }));

    const items = actor.items.contents.sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const modChildIds = new Set(
      items.filter(i => i.getFlag("neuroshima", "modParentId")).map(i => i.id)
    );
    const topItems = items.filter(i => !modChildIds.has(i.id));
    const moneyItems = topItems.filter(i => i.type === "money").sort((a, b) => b.system.coinValue - a.system.coinValue);
    context.inventory = {
      money:          moneyItems,
      weaponsMelee:   topItems.filter(i => i.type === "weapon" && i.system.weaponType === "melee"),
      weaponsRanged:  topItems.filter(i => i.type === "weapon" && ["ranged", "launcher"].includes(i.system.weaponType)),
      weaponsThrown:  topItems.filter(i => i.type === "weapon" && i.system.weaponType === "thrown"),
      grenades:       topItems.filter(i => i.type === "grenade"),
      armor:          topItems.filter(i => i.type === "armor"),
      gear:           topItems.filter(i => i.type === "gear"),
      hasWearableGear: topItems.some(i => i.type === "gear" && i.isEquippable),
      ammo:           topItems.filter(i => i.type === "ammo"),
      magazines:      topItems.filter(i => i.type === "magazine"),
      tricks:         topItems.filter(i => i.type === "trick"),
      traits:         topItems.filter(i => i.type === "trait"),
      weaponMods:     topItems.filter(i => i.type === "weapon-mod"),
      armorMods:      topItems.filter(i => i.type === "armor-mod")
    };
    this._prepareGearGroups(context.inventory);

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
    context.tricks = context.inventory.tricks;
    context.traits = context.inventory.traits;

    context.vehicleArmorLocations = NEUROSHIMA.vehicleArmorKeys.map(key => {
      const plate = source.armor?.[key];
      const label = NEUROSHIMA.vehicleLocations[key];
      const shortLabel = ["leftSide", "rightSide"].includes(key) ? `${label}Abbr` : label;
      const rating = getArmorRating(actor, key);
      const tooltip = buildBreakdownTooltip({
        title: label,
        sources: rating.details.map(({ name, effective }) => ({ label: name, value: effective })),
        totalValue: rating.totalSP
      });

      return {
        key,
        label,
        shortLabel,
        reduction: plate?.reduction ?? 0,
        weakPoint: plate?.weakPoint ?? false,
        totalEffectiveAP: rating.totalSP,
        tooltip,
        items: context.inventory.armor.filter(item => item.system.location === key && item.system.equipped)
      };
    });
    context.vehicleArmorResistances = Object.entries(NEUROSHIMA.damageCategories)
      .filter(([category]) => category !== "physical")
      .map(([category, { label }]) => ({
        category,
        label,
        locations: context.vehicleArmorLocations.map(({ key, label: locationLabel }) => {
          const rating = getArmorRating(actor, key, category);
          return {
            key,
            label: locationLabel,
            value: source.armor?.[key]?.resistances?.[category] ?? 0,
            total: rating.totalSP,
            tooltip: buildBreakdownTooltip({
              title: label,
              sources: rating.details.map(({ name, effective }) => ({ label: name, value: effective })),
              totalValue: rating.totalSP
            })
          };
        })
      }));

    const fuelMax = system.effectiveFuelCapacity;
    const fuelValue = Math.min(system.fuel.value, fuelMax);
    const fuelPercent = fuelMax > 0 ? Math.round(fuelValue / fuelMax * 100) : 0;
    context.vehicleFuel = {
      baseMax: source.fuel?.max ?? 0,
      max: fuelMax,
      value: fuelValue,
      percent: fuelPercent,
      state: fuelPercent <= 10 ? "critical" : fuelPercent <= 25 ? "reserve" : fuelPercent <= 50 ? "low" : "normal"
    };
    const encValue = parseFloat(actor.items.reduce((t, i) => t + (parseFloat(i.system?.totalWeight) || 0), 0).toFixed(2));
    const encBaseMax = source.maxLoad ?? 0;
    const encMax = system.effectiveMaxLoad;
    const encPct   = encMax > 0 ? Math.min(100, (encValue / encMax) * 100) : 0;
    let encColor = "#3a8c3a";
    if (encValue >= encMax) encColor = "#9c2a2a";
    else if (encPct >= 75)  encColor = "#a05800";
    else if (encPct >= 50)  encColor = "#8c8000";
    context.vehicleEncumbrance = { value: encValue, baseMax: encBaseMax, max: encMax, modified: encMax !== encBaseMax, pct: encPct, color: encColor };

    const enableEncumbrance = game.settings.get("neuroshima", "enableEncumbrance") ?? true;
    context.enableEncumbrance = enableEncumbrance;

    const modCategoryLabels = {
      engine:      game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Engine"),
      gearbox:     game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Gearbox"),
      brakes:      game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Brakes"),
      turbo:       game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Turbo"),
      boring:      game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Boring"),
      electronics: game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Electronics"),
      exhaust:     game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Exhaust"),
      suspension:  game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Suspension"),
      wheels:      game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Wheels"),
      frame:       game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Frame"),
      armor:       game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Armor"),
      surprises:   game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Surprises"),
      extras:      game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Extras"),
      other:       game.i18n.localize("NEUROSHIMA.VehicleMod.Categories.Other")
    };
    const modDifficultyLabels = {
      easy:           game.i18n.localize("NEUROSHIMA.Difficulty.Easy"),
      average:        game.i18n.localize("NEUROSHIMA.Difficulty.Average"),
      problematic:    game.i18n.localize("NEUROSHIMA.Difficulty.Problematic"),
      hard:           game.i18n.localize("NEUROSHIMA.Difficulty.Hard"),
      veryHard:       game.i18n.localize("NEUROSHIMA.Difficulty.VeryHard"),
      damnHard:       game.i18n.localize("NEUROSHIMA.Difficulty.DamnHard"),
      luck:           game.i18n.localize("NEUROSHIMA.Difficulty.Luck"),
      masterful:      game.i18n.localize("NEUROSHIMA.Difficulty.Masterful"),
      grandmasterful: game.i18n.localize("NEUROSHIMA.Difficulty.Grandmasterful")
    };
    context.mods               = items.filter(i => i.type === "vehicle-mod");
    context.modCategoryLabels  = modCategoryLabels;
    context.modDifficultyLabels = modDifficultyLabels;

    const damageItems = items.filter(i => i.type === "vehicle-damage");
    const maxHP = actor.getAttributeTotal("efficiency");
    /** totalDamagePoints = sum of Sprawnosc reductions across all damage items */
    const totalDamagePoints = damageItems.reduce((sum, w) => sum + (w.system.penalty || 0), 0);
    /** totalAgilityPenalty = sum of Zwrotnosc penalties across all damage items */
    const totalAgilityPenalty = damageItems.reduce((sum, w) => sum + (w.system.agilityPenalty || 0), 0);
    const totalArmorAP = (NEUROSHIMA.vehicleArmorKeys ?? []).reduce(
      (sum, key) => sum + (system.armor?.[key]?.reduction ?? 0), 0
    );
    context.combat = {
      wounds:             damageItems,
      totalDamagePoints,
      totalAgilityPenalty,
      totalArmorAP,
      maxHP
    };

    context.notes = {
      enriched: await foundry.applications.ux.TextEditor.enrichHTML(system.notes || "", {
        secrets: actor.isOwner,
        async: true,
        relativeTo: actor
      })
    };

    const condDefs = getConditions();
    const condTypeMap = Object.fromEntries(condDefs.map(c => [c.key, c.type ?? "boolean"]));

    const isTemporary = isTemporaryEffect;
    const isConditionEffect = (e) => e.isCondition;

    const temporary     = [];
    const passive       = [];
    const disabled      = [];
    const statusEffects = [];

    const pushEffect = (e, itemId, sourceName, sourceIcon, isItemEffect) => {
      const entry = {
        id: e.id,
        itemId: itemId ?? null,
        name: e.name,
        icon: e.img || "icons/svg/aura.svg",
        disabled: e.disabled,
        sourceName,
        sourceIcon,
        durationLabel: effectDurationLabel(e),
        isItemEffect: !!isItemEffect,
        manualScripts: this._prepareEffectManualScripts(e, itemId ? actor.items.get(itemId) : null)
      };
      if (isConditionEffect(e)) {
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
      const sourceActor = e.sourceActor;
      pushEffect(e, null, sourceActor?.name ?? actor.name, sourceActor?.img ?? actor.img ?? "icons/svg/mystery-man.svg", false);
    }

    for (const item of actor.items) {
      for (const e of item.effects) {
        const docType      = e.getFlag?.("neuroshima", "documentType")  ?? "actor";
        const transferType = e.getFlag?.("neuroshima", "transferType")  ?? "owningDocument";
        const equipTransfer = e.getFlag?.("neuroshima", "equipTransfer") ?? false;
        if (docType !== "actor" || transferType !== "owningDocument") continue;
        if (equipTransfer) continue;
        pushEffect(e, item.id, item.name, item.img || "icons/svg/item-bag.svg", true);
      }
    }

    context.effects = { temporary, passive, disabled, statusEffects };

    context.conditionStates = condDefs.map(c => {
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
    }).sort((a, b) => (a.type === "int" ? 1 : 0) - (b.type === "int" ? 1 : 0));

    context.itemManualScripts = this._prepareItemManualScripts(actor);

    return context;
  }

  _prepareItemManualScripts(actor) {
    const map = {};
    for (const item of (actor.items ?? [])) {
      const scripts = [];
      for (const eff of (item.effects ?? [])) {
        if (eff.disabled) continue;
        const flags = eff.system?.scriptData ?? [];
        flags.forEach((s, idx) => {
          if (s.trigger === "manual") {
            const rawLabel = s.label || eff.name;
            const label = rawLabel
              .replace(/@effect\.name/g, eff.name)
              .replace(/@item\.name/g, item.name);
            scripts.push({
              itemId: item.id,
              effectId: eff.id,
              effectName: eff.name,
              scriptIndex: idx,
              label
            });
          }
        });
      }
      if (scripts.length) map[item.id] = scripts;
    }
    return map;
  }

  /** @override */
  async _onRender(context, options) {
    await super._onRender(context, options);
    const html = this.element;
    html.querySelectorAll('[data-action="adjustQuantity"]').forEach(el => {
      el.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const item = this.document.items.get(el.closest("[data-item-id]")?.dataset.itemId);
        if (!item || !("quantity" in item.system)) return;
        let amount = 1;
        if ((event.shiftKey) && (event.ctrlKey || event.metaKey)) amount = 1000;
        else if (event.ctrlKey || event.metaKey) amount = 100;
        else if (event.shiftKey) amount = 10;
        item.update({ "system.quantity": Math.max(0, item.system.quantity - amount) });
      });
    });

    html.querySelectorAll('.vehicle-mod-row[data-item-id]').forEach(row => {
      row.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
        this._showItemContextMenu(event, row.dataset.itemId);
      });
    });
  }

  _showItemContextMenu(event, itemId) {
    const document = this.element?.ownerDocument ?? globalThis.document;
    const window = document.defaultView ?? globalThis.window;
    event.preventDefault();
    const item = this.document.items.get(itemId);
    if (!item) return;

    document.querySelectorAll('.ns-item-ctx-menu').forEach(el => el.remove());

    const canGenerateMagazine = item.type === 'weapon'
      && ['ranged', 'launcher'].includes(item.system.weaponType);
    const menuItems = [
      { action: 'edit',      icon: 'fas fa-edit',    label: game.i18n.localize('Edit') },
      { action: 'post',      icon: 'fas fa-comment',  label: game.i18n.localize('NEUROSHIMA.ContextMenu.PostToChat') },
      { action: 'duplicate', icon: 'fas fa-copy',     label: game.i18n.localize('NEUROSHIMA.ContextMenu.Duplicate') },
      { action: 'delete',    icon: 'fas fa-trash',    label: game.i18n.localize('Delete') }
    ];
    if (canGenerateMagazine) {
      menuItems.splice(-1, 0, { action: 'generateMagazine', icon: 'fas fa-boxes-stacked', label: game.i18n.localize('NEUROSHIMA.ContextMenu.GenerateLoadedMagazine') });
    }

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
        if (action === 'edit') item.sheet.render(true);
        else if (action === 'post') {
          const { NeuroshimaChatMessage } = await import("../documents/chat-message.js");
          await NeuroshimaChatMessage.postItemToChat(item, { actor: this.document });
        }
        else if (action === 'duplicate') item.clone({}, { save: true, parent: this.document });
        else if (action === 'generateMagazine') await createLoadedMagazineFromWeapon(this.document, item);
        else if (action === 'delete') item.deleteDialog();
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
    const onEscape = (e) => { if (e.key === 'Escape') cleanup(); };
    setTimeout(() => {
      document.addEventListener('click', onDocClick, { capture: true });
      document.addEventListener('contextmenu', onDocContext, { capture: true });
      document.addEventListener('keydown', onEscape);
    }, 0);
  }

  /** @override */
  async _onChangeForm(formConfig, event) {
    const input = event.target;
    const name  = input?.getAttribute?.("name") ?? input?.name;

    if (name?.startsWith("items.")) {
      const parts        = name.split(".");
      const itemId       = parts[1];
      const propertyPath = parts.slice(2).join(".");
      const item         = this.document.items.get(itemId);
      if (!item) return;

      let value;
      if (input.type === "checkbox") {
        value = input.checked;
      } else if (input.type === "number") {
        value = Math.round(Number(input.value) || 0);
      } else {
        value = input.value;
      }

      game.neuroshima.log("vehicle _onChangeForm item update", { itemId, propertyPath, value });
      await item.update({ [propertyPath]: value });
      return;
    }

    if (input?.dataset?.action === "setCrewRole") {
      const role    = input.value;
      const crewMembers = foundry.utils.deepClone(this.document.system.crewMembers.map(m => m.toObject?.() ?? m));
      const member = crewMembers.find(m => crewMemberMatches(m, input.dataset));
      if (member) {
        member.role = role;
        await this.document.update({ "system.crewMembers": crewMembers });
      }
      return;
    }

    return super._onChangeForm(formConfig, event);
  }

  /** Open a mounted weapon with crew statistics and the vehicle's inventory and position. */
  async _rollCrewWeapon(weapon, crewActor) {
    const { NeuroshimaWeaponRollDialog } = await import("../apps/dialogs/weapon-roll-dialog.js");
    const { RangedWeaponTest } = await import("../tests.mjs");
    const { NeuroshimaDice } = await import("../helpers/rolls.js");
    const isMelee = weapon.system.weaponType === "melee";
    const isLauncher = weapon.system.weaponType === "launcher";
    let ammunition;
    if (!isMelee) {
      if (weapon.system.jammed) {
        ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.WeaponIsJammed"));
        return null;
      }
      ammunition = RangedWeaponTest.planAmmunition(crewActor, weapon, 1);
      if (!ammunition.valid) {
        ui.notifications.warn(ammunition.reason === "noMagazine"
          ? game.i18n.localize("NEUROSHIMA.Notifications.NoMagazineSelected")
          : game.i18n.format("NEUROSHIMA.Notifications.OutOfAmmo", { name: weapon.name }));
        return null;
      }
    }

    const sourceToken = this._getSourceToken();
    let targets = isLauncher ? [] : Array.from(game.user.targets ?? []);
    let distance = sourceToken && targets.length ? NeuroshimaDice.measureDistance(sourceToken, targets[0]) : 0;
    let launcherTargetPoint = null;
    if (isLauncher) {
      for (const token of game.user.targets ?? []) {
        token.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: true });
      }
    }
    if (sourceToken && !targets.length) {
      const zones = ammunition?.bulletSequence?.[0]?.ammoSnapshot?.blastZones ?? [];
      const templateRadius = isLauncher ? Math.max(0, ...zones.map(zone => Number(zone.radius) || 0)) : 0;
      await this.minimize();
      let selection;
      try {
        selection = await this._waitForTarget({ templateRadius, pointOnly: isLauncher });
      } finally {
        await this.maximize();
      }
      if (!selection || (isLauncher && selection.cancelled)) return null;
      if (!selection.cancelled) {
        distance = Number(selection.distance ?? 0);
        if (isLauncher) launcherTargetPoint = selection.point ?? null;
        else if (selection.token) {
          selection.token.setTarget(true, { releaseOthers: true });
          targets = [selection.token];
        }
      }
    }

    const lastRoll = crewActor.system.lastWeaponRoll ?? {};
    const dialog = new NeuroshimaWeaponRollDialog({
      actor: crewActor, weapon,
      sourceActor: this.document, sourceToken,
      rollType: isMelee ? "melee" : "ranged",
      targets: targets.map(token => token.document?.uuid ?? token.uuid).filter(Boolean),
      launcherTargetPoint,
      lastRoll: { ...lastRoll, distance: sourceToken ? distance : (lastRoll.distance ?? 0) }
    });
    await dialog.render(true);
    return dialog;
  }

  /** @override */
  async _onDropItem(event, data) {
    const item = await fromUuid(data.uuid);
    if (!item) return;
    if (["weapon", "gear", "armor", "magazine", "ammo", "vehicle-damage", "vehicle-mod", "money", "trick", "trait", "weapon-mod", "armor-mod"].includes(item.type)) {
      return super._onDropItem(event, data);
    }
  }

  /** @override */
  async _onDropActor(event, data) {
    const dropped = await fromUuid(data.uuid);
    if (!dropped) return;
    const actor = dropped.documentName === "Token" ? dropped.actor : dropped;
    if (!actor || actor.documentName !== "Actor") return;

    const actorUuid = actor.uuid;
    const existing = this.document.system.crewMembers ?? [];
    if (existing.some(member => {
      const raw = crewMemberData(member);
      if (raw.actorUuid) return raw.actorUuid === actorUuid;
      // A legacy row can only be matched safely by actorId when the dropped
      // Actor is a world Actor. Never collapse two synthetic token Actors.
      return actor.isToken !== true && raw.actorId === actor.id;
    })) return;
    const crewMembers = existing.map(crewMemberData);
    crewMembers.push({
      actorId: actor.id,
      actorUuid,
      role: "passenger",
      exposed: false
    });
    await this.document.update({ "system.crewMembers": crewMembers });
  }

}
