import { buildBreakdownTooltip, collectDocumentEffectSources } from "../helpers/rolls.js";
import { NeuroshimaAreas, applyReadOnlySheetControls } from "../helpers/foundry-compat.js";
import { modifyArmorResistance, armorProtectionColor, createLoadedMagazineFromWeapon, getEquippableGearTypes, isGearTypeEquippable, normalizeGearType } from "../helpers/item-helper.js";
import { NeuroshimaSkillRollDialog } from "../apps/dialogs/skill-roll-dialog.js";
import { NeuroshimaScriptRunner } from "../apps/neuroshima-script-engine.js";
import { NEUROSHIMA } from "../config.js";

/** Placed tokens can override the prototype's actor link. */
export function usesLinkedActorData(actor) {
  return actor.token?.actorLink ?? actor.prototypeToken?.actorLink ?? (actor.type === "character");
}

const { HandlebarsApplicationMixin } = foundry.applications.api;
const { ActorSheetV2 } = foundry.applications.sheets;

/**
 * Build a deterministic, DOM-safe token without exposing the raw category key.
 * Two independently seeded 64-bit FNV-1a hashes make collisions negligible,
 * while keeping IDs compact even for long custom category names.
 */
export function gearCategoryIdToken(gearType) {
  const value = normalizeGearType(gearType);
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  let primary = 0xcbf29ce484222325n;
  let secondary = 0x84222325cbf29cen;

  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    for (const byte of [code & 0xff, code >>> 8]) {
      primary = ((primary ^ BigInt(byte)) * prime) & mask;
      secondary = ((secondary ^ BigInt(byte ^ 0xa5)) * prime) & mask;
    }
  }

  return `${primary.toString(36)}-${secondary.toString(36)}`;
}

/**
 * Group gear in configured category order, followed by legacy/custom keys in
 * first-seen order. Raw category keys are never used to build DOM identifiers.
 */
export function buildGearGroups(items = [], {
  gearTypes = NEUROSHIMA.gearTypes,
  equippableGearTypes = {},
  collapsedTypes = new Set(),
  localize = key => key,
  idPrefix = "ns-gear"
} = {}) {
  const grouped = new Map();
  for (const item of items ?? []) {
    const key = normalizeGearType(item?.system?.gearType);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(item);
  }

  const orderedKeys = [];
  for (const key of Object.keys(gearTypes ?? {})) {
    if (grouped.has(key)) orderedKeys.push(key);
  }
  for (const key of grouped.keys()) {
    if (!orderedKeys.includes(key)) orderedKeys.push(key);
  }

  return orderedKeys.map(key => {
    const labelKey = gearTypes?.[key];
    const items = grouped.get(key);
    return {
      ...inventoryCategory(key, labelKey ? localize(labelKey) : key, items, idPrefix, collapsedTypes, gearCategoryIdToken(key)),
      isEquippable: isGearTypeEquippable(key, equippableGearTypes),
    };
  });
}

function inventoryCategory(key, label, items, prefix, collapsed, token = key) {
  return {
    key, label, items, count: items.length, expanded: !collapsed.has(key),
    buttonId: `${prefix}-toggle-${token}`,
    panelId: `${prefix}-panel-${token}`,
    labelId: `${prefix}-label-${token}`,
    countId: `${prefix}-count-${token}`
  };
}

/** Remove collapse-state entries for categories no longer present. */
export function reconcileCollapsedGearTypes(collapsedTypes = new Set(), groups = []) {
  const present = new Set(groups.map(group => group.key));
  return new Set(Array.from(collapsedTypes).filter(key => present.has(key)));
}

/**
 * Shared base class for Neuroshima actor sheets.
 *
 * Provides utilities that are identical across NeuroshimaActorSheet,
 * NeuroshimaCreatureSheet, and NeuroshimaVehicleSheet:
 *
 *  - `_getTabs()` — build active-tab map from TABS static config
 *  - `static _showRollDialog(opts)` — open a NeuroshimaSkillRollDialog
 */
export class NeuroshimaBaseActorSheet extends HandlebarsApplicationMixin(ActorSheetV2) {

  static DEFAULT_OPTIONS = {
    actions: {
      addManualPenalty() {
        return this._editManualPenalties(rows => [...rows, { id: foundry.utils.randomID(), label: "", value: 0 }]);
      },
      removeManualPenalty(event, target) {
        return this._editManualPenalties(rows => rows.filter(row => row.id !== target.dataset.penaltyId));
      }
    }
  };

  _onItemContextMenu(event, target) {
    const wrap = target.closest("[data-item-id]");
    if (!wrap?.dataset.itemId) return;
    this._showItemContextMenu(event, wrap.dataset.itemId);
  }

  _showItemContextMenu(event, itemId) {
    const document = this.element?.ownerDocument ?? globalThis.document;
    const window = document.defaultView ?? globalThis.window;
    event.preventDefault();
    const item = this.document.items.get(itemId);
    if (!item || !this.isEditable || !this.document.isOwner) return;

    document.querySelectorAll('.ns-item-ctx-menu').forEach(el => el.remove());

    const menuItems = [
      { action: "edit", icon: "fas fa-edit", key: "Edit", run: () => item.sheet.render(true) },
      { action: "post", icon: "fas fa-comment", key: "PostToChat", run: () => this._postItemToChat(itemId) },
      { action: "duplicate", icon: "fas fa-copy", key: "Duplicate", run: () => item.clone({}, { save: true, parent: this.document }) },
      ...this._extraItemMenuActions(item),
      { action: "delete", icon: "fas fa-trash", key: "Delete", run: () => item.deleteDialog() }
    ];

    const menu = document.createElement("nav");
    const theme = this.element?.closest(".theme-light, .theme-dark")?.classList.contains("theme-light")
      ? "theme-light" : "theme-dark";
    menu.className = `ns-item-ctx-menu context-menu themed ${theme}`;
    menu.style.cssText = "position:fixed;z-index:99999;";
    const list = document.createElement("menu");
    list.className = "context-items";
    menu.append(list);
    const cleanup = () => {
      menu.remove();
      document.removeEventListener("click", outside, true);
      document.removeEventListener("contextmenu", outside, true);
      document.removeEventListener("keydown", escape);
    };
    const outside = e => { if (!menu.contains(e.target)) cleanup(); };
    const escape = e => { if (e.key === "Escape") cleanup(); };
    for (const entry of menuItems) {
      const row = document.createElement("li");
      row.className = "context-item";
      row.dataset.action = entry.action;
      const icon = document.createElement("i");
      icon.className = entry.icon + " fa-fw";
      row.append(icon, entry.label ?? game.i18n.localize("NEUROSHIMA.ContextMenu." + entry.key));
      row.addEventListener("click", async e => {
        e.stopPropagation();
        cleanup();
        if (this.isEditable && this.document.isOwner && this.document.items.has(itemId)) await entry.run(e);
      });
      list.append(row);
    }
    document.body.append(menu);
    const rect = menu.getBoundingClientRect();
    menu.style.left = Math.max(0, Math.min(event.clientX, window.innerWidth - rect.width)) + "px";
    menu.style.top = Math.max(0, Math.min(event.clientY, window.innerHeight - rect.height)) + "px";
    document.addEventListener("click", outside, true);
    document.addEventListener("contextmenu", outside, true);
    document.addEventListener("keydown", escape);
  }

  _extraItemMenuActions(item) {
    if (item.type !== "weapon" || !["ranged", "launcher"].includes(item.system.weaponType)) return [];
    return [{
      action: "generateMagazine", icon: "fas fa-boxes-stacked", key: "GenerateLoadedMagazine",
      run: () => createLoadedMagazineFromWeapon(this.document, item)
    }];
  }

  async _postItemToChat(itemId) {
    const item = this.document.items.get(itemId);
    if (!item) return;
    const { NeuroshimaChatMessage } = await import("../documents/chat-message.js");
    await NeuroshimaChatMessage.postItemToChat(item, { actor: this.document });
  }

  /** Build fame and faction relations using the world settings and item overrides. */
  _prepareReputation(context, items) {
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

  _scrollState = {};
  _collapsedGearTypes = new Set();
  _gearGroupDomPrefix = null;
  _manualPenaltyUpdates = Promise.resolve();

  async _onRollMeleeInitiative(event) {
    event?.preventDefault();
    return this._rollSheetInitiative();
  }

  /** Keep an integer copy of the initiative on the sheet, including outside combat. */
  async _rollSheetInitiative(options = {}) {
    const value = await this.document.rollInitiative(options);
    if (!Number.isFinite(value)) return null;
    await this.document.update({ "system.combat.meleeInitiative": Math.trunc(value) });
    return value;
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    context.armorProtectionExpanded = Object.fromEntries(Array.from(this._expandedArmorLocations ?? [], key => [key, true]));
    context.armorExplosiveColor = armorProtectionColor("explosive");
    context.showManualPenalties = game.settings.get("neuroshima", "showManualPenalties") === true;
    context.manualPenalties = (this.document._source?.system?.manualPenalties ?? []).map(row => ({
      ...row,
      label: row.label?.replace(/\s*[\r\n]+\s*/g, " ") ?? ""
    }));
    context.canEditManualPenalties = this.isEditable && this.document.isOwner;
    if (["character", "npc", "creature"].includes(this.document.type)) {
      // Editable fields must use source values, before Active Effects are applied.
      context.movementBase = this.document._source.system.movement;
      context.movementEffective = this.document.system.movement;
    }
    return context;
  }

  /** Save a change against the latest rows on the actor rather than the form snapshot. */
  async _editManualPenalties(edit) {
    if (!this.isEditable || !this.document.isOwner
      || game.settings.get("neuroshima", "showManualPenalties") !== true) return;
    const operation = this._manualPenaltyUpdates.then(async () => {
      const current = this.document._source.system.manualPenalties ?? [];
      await this.document.update({ "system.manualPenalties": edit(current) });
    });
    this._manualPenaltyUpdates = operation.catch(error => {
      ui.notifications.error(error, { console: true });
    });
    return this._manualPenaltyUpdates;
  }

  async _onChangeForm(formConfig, event) {
    const input = event.target;
    const field = input?.dataset?.penaltyField;
    if (field !== "label" && field !== "value") return super._onChangeForm(formConfig, event);
    const value = field === "label" ? input.value : Number(input.value);
    if (field === "value" && !Number.isSafeInteger(value)) {
      const saved = this.document._source.system.manualPenalties?.find(row => row.id === input.dataset.penaltyId);
      input.value = saved?.value ?? 0;
      return;
    }
    return this._editManualPenalties(rows => rows.map(row =>
      row.id === input.dataset.penaltyId ? { ...row, [field]: value } : row));
  }

  static _SCROLL_SELECTORS = [
    "section.window-content",
    ".skill-table",
    ".paper-doll-scrollable",
    ".wounds-list-container",
    ".inventory",
    ".combat"
  ];

  async _preRender(context, options) {
    await super._preRender(context, options);
    this._scrollState = {};
    if (!this.element) return;
    for (const sel of this.constructor._SCROLL_SELECTORS) {
      const el = this.element.querySelector(sel);
      if (el?.scrollTop > 0) this._scrollState[sel] = el.scrollTop;
    }
    for (const part of this.element.querySelectorAll("[data-application-part]")) {
      if (part.scrollTop > 0) {
        this._scrollState[`part:${part.dataset.applicationPart}`] = part.scrollTop;
      }
    }
  }

  async _onRender(context, options) {
    await super._onRender(context, options);

    this._expandedArmorLocations ??= new Set();
    this.element.querySelectorAll("[data-armor-toggle]").forEach(button => {
      const box = button.closest(".armor-location-box");
      const panel = box.querySelector(".armor-protection-panel");
      const key = button.dataset.location;
      const refresh = () => {
        const expanded = this._expandedArmorLocations.has(key);
        button.setAttribute("aria-expanded", String(expanded));
        panel.classList.toggle("is-expanded", expanded);
        panel.setAttribute("aria-hidden", String(!expanded));
        panel.inert = !expanded;
      };
      box.classList.remove("armor-protection-animate");
      refresh();
      button.addEventListener("click", () => {
        box.classList.add("armor-protection-animate");
        if (this._expandedArmorLocations.has(key)) this._expandedArmorLocations.delete(key);
        else this._expandedArmorLocations.add(key);
        refresh();
      });
    });
    this.element.querySelectorAll("[data-armor-resistance]").forEach(value => {
      for (const type of ["click", "contextmenu"]) value.addEventListener(type, event => {
        event.preventDefault();
        void modifyArmorResistance(this, event, value);
      });
    });

    applyReadOnlySheetControls(this.element, context);

    if (!Object.keys(this._scrollState).length) return;
    const savedState = { ...this._scrollState };
    setTimeout(() => {
      for (const [key, top] of Object.entries(savedState)) {
        let el;
        if (key.startsWith("part:")) {
          el = this.element?.querySelector(`[data-application-part="${key.slice(5)}"]`);
        } else {
          el = this.element?.querySelector(key);
        }
        if (el) el.scrollTop = top;
      }
    }, 0);
  }

  /**
   * Apply permission-level restrictions to the render context.
   * Must be called AFTER `context.tabs` is set.
   * - LIMITED: only the "notes" tab is visible; sets context.isLimitedView
   * - OBSERVER: all tabs visible but no editing; sets context.isObserverView
   */
  _applyPermissionRestrictions(context) {
    const LEVELS = CONST.DOCUMENT_OWNERSHIP_LEVELS;
    const userLevel = this.document.getUserLevel(game.user);
    context.isLimitedView = !game.user.isGM && userLevel <= LEVELS.LIMITED;
    context.isObserverView = !game.user.isGM && userLevel === LEVELS.OBSERVER;
    if (context.isLimitedView) {
      const notesTab = "notes";
      this.tabGroups.primary = notesTab;
      context.tabs = this._getTabs();
      for (const id of Object.keys(context.tabs)) {
        if (id !== notesTab) delete context.tabs[id];
      }
    }
  }

  /**
   * Build the tab map expected by HBS templates.
   * Reads `this.constructor.TABS.primary.tabs` and marks the active entry.
   * @returns {object} Map of tabId → tab descriptor with `active` and `cssClass` fields.
   */
  _getTabs() {
    const activeTab = this.tabGroups.primary;
    const tabs = foundry.utils.deepClone(this.constructor.TABS.primary.tabs).reduce((obj, t) => {
      obj[t.id] = t;
      return obj;
    }, {});
    for (const v of Object.values(tabs)) {
      v.active   = activeTab === v.id;
      v.cssClass = v.active ? "active" : "";
    }
    return tabs;
  }

  /** Prepare persistent, independently collapsible gear groups. */
  _prepareGearGroups(inventory) {
    if (!inventory) return inventory;
    this._gearGroupDomPrefix ??= `ns-gear-${foundry.utils.randomID()}`;

    let groups = buildGearGroups(inventory.gear ?? [], {
      gearTypes: NEUROSHIMA.gearTypes,
      equippableGearTypes: getEquippableGearTypes(),
      collapsedTypes: this._collapsedGearTypes,
      localize: key => game.i18n.localize(key),
      idPrefix: this._gearGroupDomPrefix
    });
    this._collapsedGearTypes = reconcileCollapsedGearTypes(this._collapsedGearTypes, groups);
    groups = groups.map(group => ({
      ...group,
      expanded: !this._collapsedGearTypes.has(group.key)
    }));
    inventory.gearGroups = groups;
    return inventory;
  }

  /** Toggle one category in-place, preserving scroll position and other groups. */
  _onToggleGearCategory(event, target) {
    event?.preventDefault?.();
    const group = target?.closest?.("[data-gear-category-group]");
    const key = group?.dataset?.gearType;
    if (key === undefined) return;

    const expanded = this._collapsedGearTypes.has(key);
    if (expanded) this._collapsedGearTypes.delete(key);
    else this._collapsedGearTypes.add(key);

    group.classList.toggle("collapsed", !expanded);
    const button = group.querySelector(".gear-category-toggle");
    const panel = group.querySelector(".gear-category-panel");
    button?.setAttribute("aria-expanded", String(expanded));
    if (panel) panel.hidden = !expanded;
  }

  /**
   * Prepare enabled manual scripts for an effect row in the Effects tab.
   * Item-reference placeholders use the same resolver as inventory buttons.
   */
  _prepareEffectManualScripts(effect, item = null) {
    if (!effect || effect.disabled) return [];
    const modId = effect.getFlag?.("neuroshima", "fromModId") ?? null;
    const modSnapshot = modId ? (item?.system?.mods?.[modId] ?? null) : null;
    return Array.from(effect.system?.scriptData ?? []).flatMap((script, scriptIndex) => {
      if (script.trigger !== "manual") return [];
      const rawLabel = script.label || effect.name;
      const label = NeuroshimaScriptRunner._resolveItemRef(rawLabel, item, effect, modSnapshot, modId);
      return [{
        itemId: item?.id ?? null,
        effectId: effect.id,
        effectName: effect.name,
        scriptIndex,
        label
      }];
    });
  }

  /** Execute a manual script exposed directly below an effect row. */
  async _onInvokeEffectScript(event, target) {
    event?.preventDefault?.();
    const { itemId, effectId, scriptIndex } = target.dataset;
    const item = itemId ? this.document.items.get(itemId) : null;
    const actorEffect = this.document.effects.get(effectId);
    const sourceEffectId = actorEffect?.getFlag?.("neuroshima", "sourceEffectId") ?? null;
    const effect = item?.effects.get(effectId)
      ?? (sourceEffectId ? item?.effects.get(sourceEffectId) : null)
      ?? actorEffect;
    if (!effect) return;
    await NeuroshimaScriptRunner.executeManual(this.document, effect, Number(scriptIndex));
  }

  /**
   * Open a NeuroshimaSkillRollDialog for attribute or skill tests.
   * Shared across character, creature, and vehicle sheets.
   *
   * @param {object}  opts
   * @param {number}  opts.stat              - Attribute value.
   * @param {number}  [opts.skill=0]         - Skill value (0 for attribute-only tests).
   * @param {string}  opts.label             - Localised label shown in the dialog title.
   * @param {Actor}   opts.actor             - The rolling actor.
   * @param {boolean} [opts.isSkill=false]   - True when rolling a skill test.
   * @param {string}  [opts.currentAttribute=""] - Attribute key governing the skill.
   * @param {string}  [opts.skillKey=""]     - Skill key for last-roll persistence.
   * @returns {NeuroshimaSkillRollDialog}
   */
  static async _showRollDialog({ stat, skill = 0, label, actor, isSkill = false, currentAttribute = "", skillKey = "" }) {
    const dialog = new NeuroshimaSkillRollDialog({
      actor,
      stat,
      skill,
      label,
      isSkill,
      skillKey,
      currentAttribute,
      lastRoll: actor?.system?.lastRoll || {}
    });
    dialog.render(true);
    return dialog;
  }

  _getSourceToken() {
    if (this.document.token) return this.document.token.object;
    const tokens = (globalThis.canvas?.tokens?.placeables ?? []).filter(t => t.actor?.id === this.document.id);
    if (tokens.length === 0) return null;
    if (tokens.length === 1) return tokens[0];
    const controlled = tokens.filter(t => t.controlled);
    if (controlled.length > 0) return controlled[0];
    return tokens[0];
  }

  async _waitForTarget(options = {}) {
    const { templateRadius = 0, pointOnly = false } = options;
    const actorToken = this._getSourceToken();
    if (!actorToken) {
      ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.NoActorTokenOnCanvas"));
      return null;
    }

    const body = document.body;
    const originalCursor = body.style.cursor;
    body.style.cursor = "crosshair";

    const snapPos = (x, y) => {
      try {
        if (canvas.grid?.getSnappedPoint)
          return canvas.grid.getSnappedPoint({ x, y }, { mode: CONST.GRID_SNAPPING_MODES.CENTER });
        return { x, y };
      } catch (e) { return { x, y }; }
    };

    let previewObj = null;
    let previewDoc = null;
    let areaPreview = null;

    if (templateRadius > 0 && NeuroshimaAreas.layer()?.preview) {
      try {
        const tplData = {
          t: "circle", user: game.user.id, x: 0, y: 0,
          distance: templateRadius, fillColor: game.user.color ?? "#FF0000"
        };
        areaPreview = await NeuroshimaAreas.preview(tplData);
        previewDoc = areaPreview.document;
        previewObj = areaPreview.object;
      } catch (e) {
        console.warn("Neuroshima | Template preview (waitForTarget) failed:", e);
        previewObj = null;
      }
    }

    const destroyPreview = () => {
      if (previewObj) {
        try { areaPreview.destroy(); } catch (e) {}
        previewObj = null;
      }
      for (const t of Array.from(game.user.targets)) {
        t.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: true });
      }
    };

    game.neuroshima.log("_waitForTarget: Starting click capture (window capture)");
    ui.notifications.info(game.i18n.localize(pointOnly
      ? "NEUROSHIMA.Notifications.SelectTemplatePoint"
      : "NEUROSHIMA.Notifications.SelectTargetOrPoint"));

    return new Promise((resolve) => {
      let cleanupCalled = false;

      const cleanup = (clearPreview = true) => {
        if (cleanupCalled) return;
        cleanupCalled = true;
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mousedown', onMouseDown, { capture: true });
        window.removeEventListener('contextmenu', onContextMenu, { capture: true });
        body.style.cursor = originalCursor;
        if (clearPreview) destroyPreview();
      };

      const onMouseMove = () => {
        if (!previewObj || !canvas?.mousePosition) return;
        const pos = snapPos(canvas.mousePosition.x, canvas.mousePosition.y);
        try { areaPreview.move(pos.x, pos.y); } catch (e) {}
        // A point-only blast still previews its affected tokens dynamically.
        // Clicking resolves to the template point, never to an individual token.
        if (previewObj && canvas?.tokens?.placeables) {
          const gs = canvas.grid?.size ?? 100;
          const inIds = canvas.tokens.placeables
            .filter(t => {
              const td = t.document;
              const cx = td.x + (td.width  * gs) / 2;
              const cy = td.y + (td.height * gs) / 2;
              return NeuroshimaAreas.contains(previewDoc, cx, cy, td.elevation ?? 0);
            })
            .map(t => t.id);
          const currentIds = new Set(Array.from(game.user.targets).map(t => t.id));
          for (const t of Array.from(game.user.targets)) {
            if (!inIds.includes(t.id))
              t.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: true });
          }
          for (const id of inIds) {
            if (!currentIds.has(id)) {
              const t = canvas.tokens.get(id);
              if (t) t.setTarget(true, { user: game.user, releaseOthers: false, groupSelection: true });
            }
          }
        }
      };

      const onMouseDown = async (event) => {
        if (event.button !== 0 && event.button !== 2) return;

        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();

        if (event.button === 2) {
          cleanup(true);
          game.neuroshima.log("_waitForTarget: Selection cancelled by user");
          resolve({ cancelled: true });
          return;
        }

        cleanup(false);

        const worldPos = { x: canvas.mousePosition.x, y: canvas.mousePosition.y };

        const clickedToken = pointOnly ? null : canvas.tokens.placeables.find(t => {
          if (!t.visible) return false;
          const b = t.bounds;
          return worldPos.x >= b.x && worldPos.x <= (b.x + b.width) &&
                 worldPos.y >= b.y && worldPos.y <= (b.y + b.height);
        });

        destroyPreview();

        if (clickedToken) {
          clickedToken.setTarget(true, { releaseOthers: true });
          const distance = game.neuroshima.NeuroshimaDice.measureDistance(actorToken, clickedToken);
          resolve({ distance, token: clickedToken });
        } else {
          const gridPos = canvas.grid.getCenterPoint
            ? canvas.grid.getCenterPoint({ x: worldPos.x, y: worldPos.y })
            : canvas.grid.getCenter(worldPos.x, worldPos.y);
          const distance = game.neuroshima.NeuroshimaDice.measureDistance(actorToken, gridPos);
          resolve({ distance, point: gridPos });
        }
      };

      const onContextMenu = (event) => {
        event.preventDefault();
        event.stopPropagation();
      };

      if (previewObj) window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mousedown', onMouseDown, { capture: true });
      window.addEventListener('contextmenu', onContextMenu, { capture: true });

      setTimeout(() => {
        if (!cleanupCalled) {
          cleanup(true);
          resolve(null);
        }
      }, 30000);
    });
  }
}

/** Build a member profile without disclosing statistics below Observer access. */
export function prepareMemberProfile(actor, { id, uuid, relationship }) {
  if (!actor) {
    return {
      id, uuid, relationship, name: game.i18n.localize("NEUROSHIMA.Reputation.ContactUnavailable"),
      img: "icons/svg/mystery-man.svg", showHP: false
    };
  }
  const texture = actor.token?.texture?.src || actor.prototypeToken?.texture?.src;
  const img = texture && !texture.includes("*") ? texture : actor.img || "icons/svg/mystery-man.svg";
  const row = { id, uuid, relationship, canOpen: true, name: actor.name, img, isVideo: /\.(webm|mp4|m4v|ogv)(?:[?#]|$)/i.test(img) };
  if (actor.type === "vehicle" || !actor.testUserPermission(game.user, "OBSERVER")) return row;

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

const memberTypes = new Set(["character", "npc", "creature", "vehicle"]);
export async function resolveMember(uuid) {
  const actor = await fromUuid(uuid).catch(() => null);
  return actor?.documentName === "Actor" && memberTypes.has(actor.type)
    && actor.testUserPermission(game.user, "LIMITED") ? actor : null;
}

const placementLabel = key => game.i18n.localize(`NEUROSHIMA.Encounter.${key}`);

/** V13 collects the positions first so cancelling never leaves a partial encounter. */
async function placeOnLegacyCanvas(scene, tokens) {
  canvas.tokens.activate();
  const view = canvas.app.view;
  const markers = canvas.stage.addChild(new PIXI.Container());
  const positions = [];
  let teardown, onKey, onPointer;
  try {
    ui.notifications.info(placementLabel("Placement"));
    const confirmed = await new Promise(resolve => {
      teardown = Hooks.once("canvasTearDown", () => resolve(false));
      onKey = event => {
        if (event.key !== "Escape") return;
        event.stopImmediatePropagation();
        resolve(false);
      };
      onPointer = event => {
        if (event.target !== view || ![0, 2].includes(event.button)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.button === 2 || canvas.scene !== scene) return resolve(false);
        const point = canvas.canvasCoordinatesFromClient({ x: event.clientX, y: event.clientY });
        if (!canvas.dimensions.rect.contains(point.x, point.y)) return;
        const token = tokens[positions.length];
        const { x, y } = canvas.grid.getTopLeftPoint(point);
        const position = { x: Math.round(x), y: Math.round(y) };
        const marker = markers.addChild(new PIXI.Graphics());
        marker.lineStyle(2, 0xffb05f).beginFill(0x19171f, 0.6)
          .drawRect(x, y, token.width * canvas.grid.size, token.height * canvas.grid.size).endFill();
        const text = markers.addChild(new PIXI.Text(token.name, { fontSize: 16, fill: 0xffffff }));
        text.position.set(x + 3, y + 3);
        positions.push({ ...token, ...position });
        if (positions.length === tokens.length) resolve(true);
      };
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("pointerdown", onPointer, true);
    });
    if (confirmed && canvas.scene === scene) return scene.createEmbeddedDocuments("Token", positions);
  } finally {
    window.removeEventListener("keydown", onKey, { capture: true });
    window.removeEventListener("pointerdown", onPointer, { capture: true });
    Hooks.off("canvasTearDown", teardown);
    if (!markers.destroyed) markers.destroy({ children: true });
  }
}

/** Prepare fresh token data on every deployment, including wildcard images and scene levels. */
async function prepareTokens(scene, members) {
  const roster = await Promise.all(members.map(async member => ({
    actorUuid: member.actorUuid, actor: await resolveMember(member.actorUuid), count: member.count
  })));
  if (roster.some(({ actor, count }) => !actor || !Number.isSafeInteger(count) || count < 1)) {
    throw new Error(placementLabel("Unavailable"));
  }
  for (const row of roster) {
    if (!row.actor.inCompendium) continue;
    const existing = game.actors.find(a => a._stats?.compendiumSource === row.actor.uuid);
    if (existing) row.actor = existing;
  }
  if (roster.some(row => row.actor.inCompendium)) {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: placementLabel("Deploy") }, content: `<p>${placementLabel("Import")}</p>`
    });
    if (!confirmed) return { tokens: [] };
  }
  const tokens = [];
  const sources = new Map();
  const names = new Set(scene.tokens.map(t => t.name));
  const linked = new Set();
  for (let { actorUuid, actor, count } of roster) {
    if (actor.inCompendium) actor = await game.actors.importFromCompendium(actor.compendium, actor.id);
    if (!actor?.isOwner) throw new Error(placementLabel("Unavailable"));
    const isLinked = usesLinkedActorData(actor);
    if (isLinked) {
      if (linked.has(actor.id)) continue;
      linked.add(actor.id);
      count = 1;
    }
    sources.set(actorUuid, { actorId: actor.id, count, isLinked });
    for (let i = 0; i < count; i++) {
      const overrides = canvas.level?.id ? { level: canvas.level.id } : {};
      const doc = await actor.getTokenDocument(overrides, { parent: scene });
      const data = doc.toObject();
      if (!data.actorLink && actor.prototypeToken.appendNumber) {
        const base = data.name.replace(/ \(\d+\)$/, "");
        let next = 1;
        while (names.has(data.name)) data.name = `${base} (${next++})`;
      }
      names.add(data.name);
      tokens.push(data);
    }
  }
  return { tokens, sources };
}

/** Shared roster controls for groups and encounters. */
export class NeuroshimaRosterSheet extends NeuroshimaBaseActorSheet {
  static DEFAULT_OPTIONS = {
    tag: "form",
    form: { submitOnChange: true, submitOnClose: true },
    dragDrop: [{ dragSelector: ".item[data-item-id]", dropSelector: "form" }],
    actions: {
      toggleGearCategory: this.prototype._onToggleGearCategory,
      itemContextMenu: this.prototype._onItemContextMenu,
      editImage() {
        if (!this.isEditable) return;
        const picker = new foundry.applications.apps.FilePicker.implementation({
          type: "image", callback: img => this.document.update({ img })
        });
        return picker.browse(this.document.img);
      },
      async openMember(event, target) {
        const actor = await resolveMember(target.dataset.id);
        return actor?.sheet.render(true);
      },
      editLoot(event, target) {
        return this.document.items.get(target.dataset.id)?.sheet.render(true);
      },
      removeLoot(event, target) {
        if (this.isEditable) return this.document.items.get(target.dataset.id)?.delete();
      },
    }
  };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const actor = this.document;
    const system = actor.system;
    const editable = this.isEditable && actor.isOwner;
    const isLimitedView = !actor.testUserPermission(game.user, "OBSERVER");
    this.tabGroups.primary ??= "members";
    const description = await foundry.applications.ux.TextEditor.enrichHTML(system.description || "", {
      secrets: actor.isOwner, relativeTo: actor
    });
    Object.assign(context, {
      actor, system, editable, description, isLimitedView,
      isObserverView: !isLimitedView && !actor.isOwner, tabs: this._getTabs()
    });
    if (!isLimitedView) {
      context.showWeight = game.settings.get("neuroshima", "enableEncumbrance") ?? true;
      this._gearGroupDomPrefix ??= `ns-gear-${foundry.utils.randomID()}`;
      this._collapsedGearTypes ??= new Set();
      const sections = new Map(NEUROSHIMA.lootTypes.map(type => [type, []]));
      for (const item of actor.items) {
        const quantity = item.system.quantity ?? 1;
        sections.get(item.type)?.push({
          id: item.id, uuid: item.uuid, name: item.name, img: item.img, quantity, system: item.system,
          weight: item.system.totalWeight ?? Math.round((item.system.weight ?? 0) * quantity * 100) / 100,
          canSetQuantity: editable && item.system.quantity != null
        });
      }
      context.inventory = [];
      for (const [type, items] of sections) {
        if (!items.length) continue;
        if (type === "gear") {
          context.inventory.push(...buildGearGroups(items, {
            collapsedTypes: this._collapsedGearTypes,
            localize: key => game.i18n.localize(key), idPrefix: this._gearGroupDomPrefix
          }));
        } else {
          context.inventory.push(inventoryCategory(`item-${type}`, game.i18n.localize(`TYPES.Item.${type}`),
            items, this._gearGroupDomPrefix, this._collapsedGearTypes));
        }
      }
      this._collapsedGearTypes = reconcileCollapsedGearTypes(this._collapsedGearTypes, context.inventory);
    }
    return context;
  }

  async _placeMembers(members, onPlaced) {
    if (this._placing || !game.user.isGM || !this.isEditable) return;
    const scene = globalThis.canvas?.scene;
    if (!scene || !canvas.ready) return ui.notifications.warn(placementLabel("NoScene"));
    this._placing = true;
    try {
      const { tokens, sources } = await prepareTokens(scene, members);
      if (!tokens.length || scene !== canvas.scene) return;
      await this.minimize();
      const placed = typeof canvas.tokens.placeTokens === "function"
        ? await canvas.tokens.placeTokens(tokens)
        : await placeOnLegacyCanvas(scene, tokens);
      if (placed?.length) await onPlaced?.(placed, sources);
    } catch (error) {
      ui.notifications.error(error, { console: true });
    } finally {
      this._placing = false;
      if (this.rendered && this.minimized) await this.maximize();
    }
  }

  async _onDrop(event) {
    const data = foundry.applications.ux.TextEditor.getDragEventData(event);
    if (data?.type !== "Token" || !data.uuid) return super._onDrop(event);
    const token = await fromUuid(data.uuid);
    if (token?.actor) return this._onDropActor(event, token.actor);
  }

  async _onDropItem(event, data) {
    if (!this.isEditable) return;
    const item = data.documentName === "Item" ? data : await CONFIG.Item.documentClass.fromDropData(data);
    const group = this.document.type === "group";
    if (group && item?.type === "reputation") this.tabGroups.primary = "reputation";
    else if (NEUROSHIMA.lootTypes.includes(item?.type)) this.tabGroups.primary = group ? "inventory" : "loot";
    else return ui.notifications.warn(game.i18n.localize(group ? "NEUROSHIMA.Group.DropItems" : "NEUROSHIMA.Encounter.DropLoot"));
    return super._onDropItem(event, item);
  }

  async _onChangeForm(formConfig, event) {
    const input = event.target;
    const { lootCount } = input.dataset ?? {};
    if (!lootCount) return super._onChangeForm(formConfig, event);
    if (!this.isEditable || !this.document.isOwner) return;
    const count = input.valueAsNumber;
    if (!Number.isSafeInteger(count) || count < 0) {
      input.value = input.defaultValue;
      return;
    }
    const item = this.document.items.get(lootCount);
    if (item?.system.quantity != null) return item.update({ "system.quantity": count });
  }
}
