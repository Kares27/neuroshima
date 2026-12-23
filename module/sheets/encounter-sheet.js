import { NeuroshimaRosterSheet, resolveMember, usesLinkedActorData } from "./actor-sheet-base.js";

const label = key => game.i18n.localize(`NEUROSHIMA.Encounter.${key}`);

/** Match created scene tokens to the original roster, including compendium entries. */
function subtractPlacedTokens(rows, sources, placed) {
  const totals = new Map();
  for (const { actorId } of placed) totals.set(actorId, (totals.get(actorId) ?? 0) + 1);
  return rows.filter(row => {
    const source = sources.get(row.actorUuid);
    if (!source) return true;
    const total = totals.get(source.actorId);
    if (!total) return true;
    const used = Math.min(total, source.count);
    totals.set(source.actorId, total - used);
    row.count = source.isLinked ? 0 : row.count - used;
    return row.count > 0;
  });
}

export class NeuroshimaEncounterSheet extends NeuroshimaRosterSheet {
  static DEFAULT_OPTIONS = {
    classes: ["neuroshima", "sheet", "actor", "actor-encounter"],
    position: { width: 560, height: 630 },
    window: { title: "NEUROSHIMA.Sheet.ActorEncounter", resizable: true },
    actions: {
      removeMember(event, target) {
        return this._editMembers(rows => rows.filter(row => row.actorUuid !== target.dataset.id));
      },
      deployEncounter() { return this._deployEncounter(); }
    }
  };

  static PARTS = {
    encounter: { template: "systems/neuroshima/templates/actors/encounter/encounter-sheet.hbs", scrollable: [".roster-list"] }
  };

  static TABS = {
    primary: {
      initial: "members",
      tabs: ["members", "loot", "description"].map(id => ({ id, group: "primary" }))
    }
  };

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const { system, editable, isLimitedView } = context;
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
    context.canDeploy = editable && game.user.isGM;
    return context;
  }

  async _editMembers(edit) {
    if (!this.isEditable || !this.document.isOwner) return;
    const members = this.document.system.members.map(({ actorUuid, count }) => ({ actorUuid, count }));
    await this.document.update({ "system.members": edit(members) });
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

  async _onChangeForm(formConfig, event) {
    const input = event.target;
    const { memberCount } = input.dataset ?? {};
    if (!memberCount) return super._onChangeForm(formConfig, event);
    if (!this.isEditable || !this.document.isOwner) return;
    const count = input.valueAsNumber;
    if (!Number.isSafeInteger(count) || count < 1) {
      input.value = input.defaultValue;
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
    await this._pendingCount;
    const consume = this.element?.querySelector('[name="system.consumePlacedTokens"]')?.checked
      ?? this.document.system.consumePlacedTokens;
    return this._placeMembers(this.document.system.members, consume ? (placed, sources) =>
      this._editMembers(rows => subtractPlacedTokens(rows, sources, placed)) : null);
  }
}
