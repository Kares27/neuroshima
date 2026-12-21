/**
 * Custom Combatant document for Neuroshima 1.5.
 *
 * Delegates initiative rolling to the actor, which is responsible for
 * presenting the appropriate dialog and computing the final value.
 */
export class NeuroshimaCombatant extends Combatant {
  /**
   * Delegate to the actor's `rollInitiative` method so that the system-specific
   * dialog and formula logic are centralised on the actor side.
   * @override
   */
  async rollInitiative(formula) {
    if (!this.actor) return this;
    await this.actor.rollInitiative({
        combatant: this,
        formula: formula
    });
    return this;
  }

  /**
   * Returns a zero-value Roll as a stub — actual initiative values are written
   * directly to the combatant document by the actor's roll handler, not
   * computed here.
   * @override
   */
  getInitiativeRoll(formula) {
    formula = formula || "0";
    return new Roll(formula);
  }
}

/**
 * Custom Combat document for Neuroshima 1.5.
 *
 * Overrides `rollInitiative` to route through the actor's roll handler rather
 * than Foundry's default formula-based path, giving the actor full control over
 * the dialog, modifiers, and the final written value.
 */
export class NeuroshimaCombat extends Combat {
  /** Each test updates its own combatant without requiring ownership of the encounter. */
  async rollInitiative(ids, { formula } = {}) {
    for (const id of typeof ids === "string" ? [ids] : ids) {
      const combatant = this.combatants.get(id);
      if (combatant?.isOwner && combatant.actor) await combatant.rollInitiative(formula);
    }
    return this;
  }

  /**
   * Override to prevent Foundry's default per-turn movement history clearing.
   * Neuroshima tracks movement per-round instead — clearing is done manually
   * in the combatRound hook at the start of each new round.
   * @override
   */
  async _clearMovementHistoryOnStartTurn() {}
}
