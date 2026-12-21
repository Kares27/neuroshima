import { NeuroshimaAreas, applyReadOnlySheetControls } from "../helpers/foundry-compat.js";
import { modifyArmorResistance, armorProtectionColor, getEquippableGearTypes, isGearTypeEquippable, normalizeGearType } from "../helpers/item-helper.js";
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
    const idToken = gearCategoryIdToken(key);
    return {
      key,
      label: labelKey ? localize(labelKey) : key,
      count: items.length,
      items,
      isEquippable: isGearTypeEquippable(key, equippableGearTypes),
      expanded: !collapsedTypes.has(key),
      buttonId: `${idPrefix}-toggle-${idToken}`,
      panelId: `${idPrefix}-panel-${idToken}`,
      labelId: `${idPrefix}-label-${idToken}`,
      countId: `${idPrefix}-count-${idToken}`
    };
  });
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
