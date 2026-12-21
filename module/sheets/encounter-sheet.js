import { NEUROSHIMA } from "../config.js";
import { NeuroshimaBaseActorSheet, usesLinkedActorData } from "./actor-sheet-base.js";

const memberTypes = new Set(["character", "npc", "creature", "vehicle"]);
const label = key => game.i18n.localize(`NEUROSHIMA.Encounter.${key}`);

async function resolveMember(uuid) {
  const actor = await fromUuid(uuid).catch(() => null);
  return actor?.documentName === "Actor" && memberTypes.has(actor.type)
    && actor.testUserPermission(game.user, "LIMITED") ? actor : null;
}

/** V13 collects the positions first so cancelling never leaves a partial encounter. */
async function placeOnLegacyCanvas(scene, tokens) {
  canvas.tokens.activate();
  const view = canvas.app.view;
  const markers = canvas.stage.addChild(new PIXI.Container());
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const positions = [];
  let teardown;
  try {
    ui.notifications.info(label("Placement"));
    const confirmed = await new Promise(resolve => {
      teardown = Hooks.once("canvasTearDown", () => resolve(false));
      window.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.stopImmediatePropagation();
        resolve(false);
      }, options);
      window.addEventListener("pointerdown", event => {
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
      }, options);
    });
    controller.abort();
    if (confirmed && canvas.scene === scene) return await scene.createEmbeddedDocuments("Token", positions);
  } finally {
    controller.abort();
    Hooks.off("canvasTearDown", teardown);
    if (!markers.destroyed) markers.destroy({ children: true });
  }
}

/** Prepare fresh token data on every deployment, including wildcard images and scene levels. */
async function prepareTokens(scene, members) {
  const roster = await Promise.all(members.map(async member => ({
    actor: await resolveMember(member.actorUuid), count: member.count
  })));
  if (roster.some(({ actor, count }) => !actor || !Number.isSafeInteger(count) || count < 1)) {
    throw new Error(label("Unavailable"));
  }
  for (const row of roster) {
    if (!row.actor.inCompendium) continue;
    const existing = game.actors.find(a => a._stats?.compendiumSource === row.actor.uuid);
    if (existing) row.actor = existing;
  }
  if (roster.some(row => row.actor.inCompendium)) {
    const confirmed = await foundry.applications.api.DialogV2.confirm({
      window: { title: label("Deploy") }, content: `<p>${label("Import")}</p>`
    });
    if (!confirmed) return [];
  }
  const tokens = [];
  const names = new Set(scene.tokens.map(t => t.name));
  const linked = new Set();
  for (let { actor, count } of roster) {
    if (actor.inCompendium) actor = await game.actors.importFromCompendium(actor.compendium, actor.id);
    if (!actor?.isOwner) throw new Error(label("Unavailable"));
    if (usesLinkedActorData(actor)) {
      if (linked.has(actor.id)) continue;
      linked.add(actor.id);
      count = 1;
    }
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
  return tokens;
}

export class NeuroshimaEncounterSheet extends NeuroshimaBaseActorSheet {
  static DEFAULT_OPTIONS = {
    tag: "form",
    classes: ["neuroshima", "sheet", "actor", "actor-encounter"],
    position: { width: 680, height: 630 },
    window: { title: "NEUROSHIMA.Sheet.ActorEncounter", resizable: true },
    form: { submitOnChange: true, submitOnClose: true },
    dragDrop: [{ dragSelector: ".item[data-item-id]", dropSelector: "form" }],
    actions: {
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
      removeMember(event, target) {
        return this._editMembers(rows => rows.filter(row => row.actorUuid !== target.dataset.id));
      },
      editLoot(event, target) {
        return this.document.items.get(target.dataset.id)?.sheet.render(true);
      },
      removeLoot(event, target) {
        if (this.isEditable) return this.document.items.get(target.dataset.id)?.delete();
      },
      deployEncounter() { return this._deployEncounter(); }
    }
  };

  static PARTS = {
    encounter: { template: "systems/neuroshima/templates/actors/encounter/encounter-sheet.hbs", scrollable: [".encounter-list"] }
  };

  static TABS = {
    primary: {
      initial: "members",
      tabs: ["members", "loot", "description"].map(id => ({ id, group: "primary" }))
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
    Object.assign(context, { actor, system, editable, description, isLimitedView, tabs: this._getTabs() });
    if (isLimitedView) return context;
    context.members = await Promise.all(system.members.map(async ({ actorUuid, count }) => {
      const member = await resolveMember(actorUuid);
      const linked = member && usesLinkedActorData(member);
      const img = member?.prototypeToken.texture.src;
      return {
        id: actorUuid, available: !!member, linked, count: linked ? 1 : count,
        name: member?.name ?? game.i18n.localize("NEUROSHIMA.Reputation.ContactUnavailable"),
        typeLabel: member ? game.i18n.localize(`TYPES.Actor.${member.type}`) : "",
        img: img && !img.includes("*") ? img : member?.img || "icons/svg/mystery-man.svg"
      };
    }));
    context.total = context.members.reduce((sum, row) => sum + row.count, 0);
    context.canDeploy = editable && game.user.isGM && context.total > 0;
    context.loot = actor.items.map(item => ({
      id: item.id, name: item.name, img: item.img, quantity: item.system.quantity ?? 1,
      canSetQuantity: editable && item.system.quantity != null
    }));
    return context;
  }

  async _editMembers(edit) {
    if (!this.isEditable || !this.document.isOwner) return;
    const members = this.document.system.members.map(({ actorUuid, count }) => ({ actorUuid, count }));
    await this.document.update({ "system.members": edit(members) });
  }

  async _onDrop(event) {
    const data = foundry.applications.ux.TextEditor.getDragEventData(event);
    if (data?.type !== "Token" || !data.uuid) return super._onDrop(event);
    const token = await fromUuid(data.uuid);
    if (token?.actor) return this._onDropActor(event, token.actor);
  }

  async _onDropActor(event, data) {
    if (!this.isEditable || !data.uuid) return;
    const source = await resolveMember(data.uuid);
    const actor = source?.isToken ? game.actors.get(source.id) : source;
    if (!actor) return ui.notifications.warn(label("DropMembers"));
    const linked = usesLinkedActorData(actor);
    if (linked && this.document.system.members.some(m => m.actorUuid === actor.uuid)) {
      return ui.notifications.warn(label("Linked"));
    }
    this.tabGroups.primary = "members";
    return this._editMembers(rows => {
      const row = rows.find(m => m.actorUuid === actor.uuid);
      if (row) row.count++;
      else rows.push({ actorUuid: actor.uuid, count: 1 });
      return rows;
    });
  }

  async _onDropItem(event, data) {
    if (!this.isEditable) return;
    const item = data.documentName === "Item" ? data : await CONFIG.Item.documentClass.fromDropData(data);
    if (!NEUROSHIMA.lootTypes.includes(item?.type)) return ui.notifications.warn(label("DropLoot"));
    this.tabGroups.primary = "loot";
    return super._onDropItem(event, item);
  }

  async _onChangeForm(formConfig, event) {
    const input = event.target;
    const { memberCount, lootCount } = input.dataset ?? {};
    if (!memberCount && !lootCount) return super._onChangeForm(formConfig, event);
    if (!this.isEditable || !this.document.isOwner) return;
    const count = input.valueAsNumber;
    if (!Number.isSafeInteger(count) || count < (memberCount ? 1 : 0)) {
      input.value = input.defaultValue;
      return;
    }
    if (lootCount) {
      const item = this.document.items.get(lootCount);
      if (item?.system.quantity != null) return item.update({ "system.quantity": count });
      return;
    }
    // Clicking Deploy can blur the quantity input before Foundry finishes saving it.
    const pending = this._saveCount(memberCount, count);
    this._pendingCount = pending;
    try {
      await pending;
    } finally {
      if (this._pendingCount === pending) this._pendingCount = null;
    }
  }

  async _saveCount(memberCount, count) {
    await this._pendingCount;
    const actor = await resolveMember(memberCount);
    if (!actor || usesLinkedActorData(actor)) return this.render();
    return this._editMembers(rows => rows.map(row => row.actorUuid === memberCount ? { ...row, count } : row));
  }

  async _deployEncounter() {
    if (this._placing || !game.user.isGM || !this.isEditable) return;
    const scene = globalThis.canvas?.scene;
    if (!scene || !canvas.ready) return ui.notifications.warn(label("NoScene"));
    this._placing = true;
    try {
      await this._pendingCount;
      const tokens = await prepareTokens(scene, this.document.system.members);
      if (!tokens.length || scene !== canvas.scene) return;
      await this.minimize();
      if (typeof canvas.tokens.placeTokens === "function") await canvas.tokens.placeTokens(tokens);
      else await placeOnLegacyCanvas(scene, tokens);
    } catch (error) {
      ui.notifications.error(error, { console: true });
    } finally {
      this._placing = false;
      if (this.rendered && this.minimized) await this.maximize();
    }
  }
}
