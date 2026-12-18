const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;
import { NEUROSHIMA } from "../../config.js";
import { advancementSnapshot, advancementCost, commitAdvancement } from "../../helpers/xp.js";

/** Keep proposed levels in the window until the owner confirms the purchase. */
export class AdvancementPlanner extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["neuroshima", "advancement-planner"],
    window: { title: "NEUROSHIMA.XP.Plan.Title", resizable: true },
    position: { width: 900, height: 690 }
  };

  static PARTS = {
    plan: { template: "systems/neuroshima/templates/dialog/advancement-planner.hbs" }
  };

  constructor(actor) {
    super();
    this.actor = actor;
  }

  async _prepareContext() {
    this.snapshot = advancementSnapshot(this.actor);
    return { ...this.snapshot, name: this.actor.name };
  }

  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element.querySelector(".xp-plan");
    const snapshot = this.snapshot;
    const rows = [...context.attributes, ...context.groups.flatMap(group => group.skills)];
    const controls = rows.map(row => {
      const input = root.querySelector(`[data-level="${row.path}"]`);
      input.disabled = row.base >= row.max;
      const line = input.closest(".xp-plan-row");
      const modifier = line.querySelector("[data-percent]");
      modifier.disabled = input.disabled;
      return { row, input, line, modifier };
    });
    const search = root.querySelector("[type=search]");
    const onlySpec = root.querySelector("[type=checkbox]");
    const submit = root.querySelector("[data-buy]");
    const summary = root.querySelector("[data-summary]");
    const balance = root.querySelector("[data-balance]");
    const globalModifier = root.querySelector("[data-global-percent]");
    const filter = () => {
      const query = search.value.trim().toLocaleLowerCase();
      let any = false;
      for (const group of root.querySelectorAll(".xp-skill-group")) {
        const match = group.querySelector("h4").textContent.toLocaleLowerCase().includes(query);
        const allowed = !onlySpec.checked || group.classList.contains("specialized");
        let visible = false;
        for (const row of group.querySelectorAll(".xp-plan-row")) {
          row.hidden = !allowed || !(match || row.querySelector("label").textContent.toLocaleLowerCase().includes(query));
          visible ||= !row.hidden;
        }
        group.hidden = !visible;
        any ||= visible;
      }
      root.querySelector("[data-no-results]").hidden = any;
    };
    const refresh = () => {
      const targets = new Map();
      const globalPercent = globalModifier.valueAsNumber;
      let total = 0, valid = true;
      summary.replaceChildren();
      for (const { row, input, line, modifier } of controls) {
        const level = input.valueAsNumber;
        const percent = modifier.validity.valid && (row.attribute || globalModifier.validity.valid)
          ? Math.max(-100, (row.attribute ? 0 : globalPercent) + modifier.valueAsNumber)
          : NaN;
        const cost = advancementCost(this.actor, row, level, percent);
        const next = advancementCost(this.actor, row, level + 1, percent);
        line.querySelector("[data-cost]").textContent = cost ?? "—";
        line.querySelector("[data-next]").textContent = next === null || cost === null ? "—" : next - cost;
        line.querySelector("[data-step='-1']").disabled = !(level > row.base);
        line.querySelector("[data-step='1']").disabled = !(level < row.max);
        line.classList.toggle("planned", cost !== null && level > row.base);
        if (cost === null) { valid = false; continue; }
        if (level === row.base) continue;
        targets.set(row.path, { level, percent });
        total += cost;
        const item = document.createElement("li");
        const label = percent ? `${row.label} (${percent > 0 ? "+" : ""}${percent}%)` : row.label;
        for (const value of [label, `${row.base} → ${level}`, cost]) {
          const cell = document.createElement("span");
          cell.textContent = value;
          item.append(cell);
        }
        summary.append(item);
      }
      const remaining = context.current - total;
      root.querySelector("[data-empty]").hidden = targets.size > 0;
      root.querySelector("[data-total]").textContent = total;
      balance.textContent = remaining;
      balance.classList.toggle("debt", remaining < 0);
      root.querySelector("[data-warning]").hidden = remaining >= 0;
      submit.disabled = !valid || !targets.size || !!this.saving;
      return { targets, total, remaining };
    };
    root.oninput = event => event.target.matches("input[type=number]") ? refresh() : filter();
    root.onclick = async event => {
      const button = event.target.closest("button");
      if (!button || this.saving) return;
      if (button.dataset.step) {
        const input = button.closest(".xp-plan-row").querySelector("input");
        input.stepUp(Number(button.dataset.step));
        refresh();
      } else if (button.hasAttribute("data-reset")) {
        globalModifier.value = 0;
        for (const { input, row, modifier } of controls) {
          input.value = row.base;
          modifier.value = 0;
        }
        refresh();
      } else if (button === submit) {
        const { targets, total, remaining } = refresh();
        if (submit.disabled) return;
        this.saving = true;
        submit.disabled = true;
        try {
          const confirm = game.i18n.format("NEUROSHIMA.XP.Plan.Confirm", { total, remaining });
          const warning = remaining < 0 ? game.i18n.localize("NEUROSHIMA.XP.Dialog.DebtWarning") : "";
          if (!await foundry.applications.api.DialogV2.confirm({
            window: { title: game.i18n.localize("NEUROSHIMA.XP.Plan.Title") },
            content: `<p>${confirm}</p><strong>${warning}</strong>`,
            classes: ["neuroshima"], rejectClose: false
          })) return;
          if (await commitAdvancement(this.actor, snapshot, targets)) await this.close();
          else {
            ui.notifications.warn(game.i18n.localize("NEUROSHIMA.XP.Plan.Stale"));
            this.saving = false;
            if (this.actor.isOwner) await this.render();
            else await this.close();
          }
        } catch (error) {
          ui.notifications.error(error.message);
        } finally {
          this.saving = false;
          if (root.isConnected) refresh();
        }
      }
    };
    refresh();
  }
}

export class AmmunitionLoadingDialog {
  static async wait({ ammo, magazine }) {
    const currentCount = magazine.system.totalCount;
    const capacity = magazine.system.capacity;
    const remainingSpace = Math.max(0, capacity - currentCount);
    const maxToLoad = Math.min(ammo.system.quantity, remainingSpace);

    if (maxToLoad <= 0) {
      ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Notifications.MagazineFull"));
      return null;
    }

    if (ammo.system.caliber !== magazine.system.caliber) {
        const confirmed = await foundry.applications.api.DialogV2.confirm({
            window: { title: game.i18n.localize("NEUROSHIMA.Dialog.CaliberMismatch.Title") },
            content: `<p>${game.i18n.format("NEUROSHIMA.Dialog.CaliberMismatch.Content", {
                ammo: ammo.system.caliber,
                mag: magazine.system.caliber
            })}</p>`,
            classes: ["neuroshima"]
        });
        if (!confirmed) return null;
    }

    const content = `
      <div class="neuroshima ammo-loading-dialog">
        <p>${game.i18n.format("NEUROSHIMA.Dialog.AmmoLoading.Content", {
          name: ammo.name,
          mag: magazine.name,
          max: maxToLoad
        })}</p>
        <div class="form-group">
          <label>${game.i18n.localize("NEUROSHIMA.Dialog.AmmoLoading.Amount")}</label>
          <div class="form-fields">
            <input type="number" name="amount" value="${maxToLoad}" min="1" max="${maxToLoad}" step="1" autofocus>
          </div>
        </div>
      </div>
    `;

    const amount = await foundry.applications.api.DialogV2.wait({
      window: {
        title: game.i18n.localize("NEUROSHIMA.Dialog.AmmoLoading.Title")
      },
      content: content,
      buttons: [
        {
          action: "load",
          label: game.i18n.localize("NEUROSHIMA.Actions.Load"),
          default: true,
          callback: (event, button, dialog) => {
            const val = parseInt(button.form.elements.amount.value);
            return Math.clamp(val, 1, maxToLoad);
          }
        },
        {
          action: "cancel",
          label: game.i18n.localize("NEUROSHIMA.Actions.Cancel"),
          callback: () => null
        }
      ],
      classes: ["neuroshima"],
      rejectClose: false
    });

    return amount;
  }
}

export class RestDialog {
  static async wait(actor) {
    const { CombatHelper } = await import("../../helpers/combat-helper.js");
    const template = "systems/neuroshima/templates/dialog/rest-dialog.hbs";
    const content = await foundry.applications.handlebars.renderTemplate(template, {});
    const read = form => ({
      days: form.elements.days.valueAsNumber,
      regularPenalty: form.elements.regularPenalty.valueAsNumber,
      bruisePenalty: form.elements.bruisePenalty.valueAsNumber
    });

    try {
      const result = await foundry.applications.api.DialogV2.wait({
        window: {
          title: game.i18n.localize("NEUROSHIMA.Rest.Title")
        },
        position: { width: 460 },
        content: content,
        render: (_event, dialog) => {
          const root = dialog.element ?? dialog;
          const form = root.matches("form") ? root : root.querySelector("form");
          const refresh = () => {
            const preview = CombatHelper.previewRest(actor, read(form));
            const confirm = form.querySelector('button[data-action="rest"]');
            if (confirm) confirm.disabled = !preview?.wounds.length;
            this._renderPreview(form, preview);
          };
          form.querySelector(".rest-config-grid").oninput = refresh;
          refresh();
        },
        buttons: [
          {
            action: "rest",
            label: game.i18n.localize("NEUROSHIMA.Rest.Button"),
            default: true,
            callback: (_event, button) => {
              const data = read(button.form);
              return CombatHelper.previewRest(actor, data)?.wounds.length ? data : null;
            }
          },
          {
            action: "cancel",
            label: game.i18n.localize("NEUROSHIMA.Actions.Cancel"),
            callback: () => null
          }
        ],
        classes: ["neuroshima"],
        rejectClose: false
      });
      return result;
    } catch (e) {
      return null;
    }
  }

  /** Refresh the rest totals without replacing the input fields. */
  static _renderPreview(form, preview) {
    const summary = form.querySelector("[data-rest-summary]");
    const status = form.querySelector("[data-rest-status]");
    summary.hidden = !preview?.wounds.length;
    status.hidden = !summary.hidden;
    if (summary.hidden) {
      status.textContent = game.i18n.localize(preview ? "NEUROSHIMA.Rest.NoWounds" : "NEUROSHIMA.Rest.InvalidValues");
      return;
    }

    for (const [type, { before, after }] of Object.entries(preview.totals)) {
      summary.querySelector(`[data-rest-reduction="${type}"]`).textContent = `${before}% → ${after}%`;
    }
    summary.querySelector("[data-rest-healed]").textContent = `${preview.healed}/${preview.wounds.length}`;
  }
}

export class EditRollDialog extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(message, test, options={}) {
        super(options);
        this.message = message;
        this.test = test;
    }

    static DEFAULT_OPTIONS = {
        id: "edit-roll-dialog",
        tag: "form",
        classes: ["neuroshima", "edit-roll-dialog"],
        window: {
            title: "NEUROSHIMA | Edycja rzutu",
            resizable: true
        },
        position: {
            width: 460,
            height: "auto"
        },
        form: {
            handler: EditRollDialog.#onSubmit,
            closeOnSubmit: true
        }
    };

    static PARTS = {
        form: {
            template: "systems/neuroshima/templates/apps/edit-roll-dialog.hbs"
        }
    };

    async _prepareContext(options) {
        const flags = foundry.utils.deepClone(this.test.result);
        flags.rawResults ??= (flags.modifiedResults ?? []).map(die => die.original);
        const messageType = this.message.getFlag("neuroshima", "messageType");
        const storedBasePenalty = Number(flags.penalties?.base);
        const storedDifficultyLabel = flags.baseDifficultyLabel ?? flags.baseDifficulty?.label;
        const difficultyKey = messageType === "healing"
          ? Object.entries(NEUROSHIMA.difficulties)
            .find(([, difficulty]) => difficulty.label === storedDifficultyLabel)?.[0] ?? "average"
          : Number.isFinite(storedBasePenalty)
            ? Object.entries(NEUROSHIMA.difficulties)
              .find(([, difficulty]) => Number(difficulty.min) === storedBasePenalty)?.[0] ?? "average"
            : "average";
        flags.baseDifficulty ??= foundry.utils.deepClone(
          NEUROSHIMA.difficulties[difficultyKey] ?? NEUROSHIMA.difficulties.average
        );
        flags.baseStat ??= flags.stat
          ?? (Number(flags.target ?? 0) - Number(flags.baseDifficulty?.mod ?? 0));
        flags.baseSkill ??= flags.skill ?? 0;
        flags.attributeBonus ??= 0;
        flags.skillBonus ??= 0;
        flags.manualSuccessPoints = this.test.preData.manualSuccessPoints ?? 0;
        flags.penalties ??= {};
        for (const key of ["mod", "wounds", "armor", "disease", "effects"]) flags.penalties[key] ??= 0;
        if (messageType === "healing") {
          flags.penalties.mod = Number(flags.penalties.mod) - Number(NEUROSHIMA.difficulties[difficultyKey]?.min ?? 0);
        }
        return {
            rollData: flags,
            dice: (flags?.rawResults ?? []).map((value, index) => ({
              index,
              displayIndex: index + 1,
              value: Number.isFinite(Number(value)) ? Number(value) : ""
            })),
            difficulties: Object.entries(NEUROSHIMA.difficulties).map(([key, difficulty]) => ({
              key, label: game.i18n.localize(difficulty.label), selected: key === difficultyKey
            }))
        };
    }

    static async #onSubmit(event, form, formData) {
        const data = formData.object;
        const rawResults = (this.test.result.rawResults ?? []).map((value, index) =>
          Math.clamp(Number(data[`die${index}`] ?? value), 1, this.test.constructor.dieSides)
        );
        await this.test.edit({
          rawResults,
          preData: {
            stat: Number(data.baseStat ?? 0),
            skill: Number(data.baseSkill ?? 0),
            attributeBonus: Number(data.attributeBonus ?? 0),
            skillBonus: Number(data.skillBonus ?? 0),
            manualSuccessPoints: Math.trunc(Number(data.manualSuccessPoints) || 0),
            isOpen: data.isOpen === "true",
            penalties: {
              base: Number(NEUROSHIMA.difficulties[data.difficultyKey]?.min ?? 0),
              mod: Number(data.penaltyMod ?? 0),
              wounds: Number(data.penaltyWounds ?? 0),
              armor: Number(data.penaltyArmor ?? 0),
              disease: Number(data.penaltyDisease ?? 0),
              effects: Number(data.penaltyEffects ?? 0)
            }
          }
        }, { message: this.message });
    }

}
