import { NEUROSHIMA, normalizePainPenalties } from "../../config.js";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

/** Configure treatment and pain resistance for the world. */
export class HealingConfig extends HandlebarsApplicationMixin(ApplicationV2) {
    /** @inheritdoc */
    static DEFAULT_OPTIONS = {
        id: "healing-config",
        tag: "form",
        classes: ["neuroshima", "neuroshima-settings", "healing-config"],
        window: {
            title: "NEUROSHIMA.Settings.HealingConfig.Title",
            resizable: true
        },
        position: {
            width: 500,
            height: 760
        },
        form: {
            handler: async function(event, form, formData) {
                await this._onSubmit(event, form, formData);
            },
            submitOnChange: false,
            closeOnSubmit: true
        }
    };

    /** @inheritdoc */
    static PARTS = {
        form: {
            template: "systems/neuroshima/templates/apps/healing-config.hbs"
        }
    };

    /** @inheritdoc */
    async _prepareContext(options) {
        const healingDifficulties = game.settings.get("neuroshima", "healingDifficulties") ?? {
            D: "average",
            L: "average",
            C: "problematic",
            K: "problematic"
        };
        
        const patientCardVersion = game.settings.get("neuroshima", "patientCardVersion");
        const allowRepeatedHealing = game.settings.get("neuroshima", "allowRepeatedHealing") ?? false;
        const healingScriptModifierOnFailure = game.settings.get("neuroshima", "healingScriptModifierOnFailure") ?? false;
        
        const difficultyOptions = Object.entries(NEUROSHIMA.difficulties).reduce((acc, [key, data]) => {
            acc[key] = game.i18n.localize(data.label);
            return acc;
        }, {});

        const patientCardOptions = {
            "simple": game.i18n.localize("NEUROSHIMA.Settings.PatientCardVersion.Simple"),
            "extended": game.i18n.localize("NEUROSHIMA.Settings.PatientCardVersion.Extended")
        };

        const painPenalties = normalizePainPenalties(game.settings.get("neuroshima", "painPenalties"));
        return {
            config: {
                healingDifficulties: healingDifficulties,
                patientCardVersion: patientCardVersion,
                allowRepeatedHealing: allowRepeatedHealing,
                healingScriptModifierOnFailure: healingScriptModifierOnFailure
            },
            damageTypes: Object.entries(painPenalties).map(([key, penalties]) => ({
                key, label: game.i18n.localize(NEUROSHIMA.woundConfiguration[key].fullLabel),
                penalties, fixed: penalties.length === 1
            })),
            difficultyOptions: difficultyOptions,
            patientCardOptions: patientCardOptions
        };
    }

    /**
     * Handle form submission - saves healing settings
     * @param {Event} event 
     * @param {HTMLFormElement} form 
     * @param {FormDataExtended} formData 
     */
    async _onSubmit(event, form, formData) {
        const data = formData.object;
        
        game.neuroshima.log("Attempting to save healing settings:", data);
        game.neuroshima.log("Is GM:", game.user.isGM);
        
        try {
            const painPenalties = normalizePainPenalties(game.settings.get("neuroshima", "painPenalties"));
            for (const [type, values] of Object.entries(painPenalties)) {
                painPenalties[type] = values.map((value, index) => {
                    const input = data[`pain-${type}-${index}`];
                    return input == null || input === "" ? value : Number(input);
                });
            }
            const healingDifficulties = {
                "D": String(data["difficulty-D"] || "average"),
                "L": String(data["difficulty-L"] || "average"),
                "C": String(data["difficulty-C"] || "problematic"),
                "K": String(data["difficulty-K"] || "problematic")
            };
            
            const patientCardVersion = String(data.patientCardVersion || "simple");
            const allowRepeatedHealing = data.allowRepeatedHealing === true || data.allowRepeatedHealing === "true";
            const healingScriptModifierOnFailure = data.healingScriptModifierOnFailure === true || data.healingScriptModifierOnFailure === "true";
            
            game.neuroshima.log("Settings to save:", {
                healingDifficulties,
                patientCardVersion,
                allowRepeatedHealing,
                healingScriptModifierOnFailure
            });
            
            const updates = [
                game.settings.set("neuroshima", "painPenalties", normalizePainPenalties(painPenalties)),
                game.settings.set("neuroshima", "healingDifficulties", healingDifficulties),
                game.settings.set("neuroshima", "patientCardVersion", patientCardVersion),
                game.settings.set("neuroshima", "allowRepeatedHealing", allowRepeatedHealing),
                game.settings.set("neuroshima", "healingScriptModifierOnFailure", healingScriptModifierOnFailure)
            ];
            
            await Promise.all(updates);
            
            const readback = game.settings.get("neuroshima", "healingDifficulties");
            game.neuroshima.log("Readback healingDifficulties:", readback);
            game.neuroshima.log("Healing settings saved successfully");
            
            ui.notifications.info(game.i18n.localize("NEUROSHIMA.Settings.HealingConfig.Saved"));
            foundry.applications.settings.SettingsConfig.reloadConfirm();
        } catch (err) {
            game.neuroshima.error("Error saving healing settings:", err);
            ui.notifications.error(game.i18n.localize("NEUROSHIMA.Notifications.SettingsSaveError") + ": " + err.message);
        }
    }
}
