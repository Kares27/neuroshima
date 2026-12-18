import { NEUROSHIMA, normalizeVehicleDurabilityResults } from "../../config.js";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export class VehicleConfig extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "vehicle-config",
        tag: "form",
        classes: ["neuroshima", "neuroshima-settings", "vehicle-config"],
        window: { title: "NEUROSHIMA.Settings.VehicleConfig.Title", resizable: true },
        position: { width: 560, height: "auto" },
        form: {
            async handler(_event, _form, formData) {
                const { unifiedVehicleDamage, durability } = foundry.utils.expandObject(formData.object);
                const { legacy } = game.settings.get("neuroshima", "vehicleDurabilityResults");
                await game.settings.set("neuroshima", "vehicleDurabilityResults", normalizeVehicleDurabilityResults({ ...durability, legacy }));
                await game.settings.set("neuroshima", "unifiedVehicleDamage", unifiedVehicleDamage === true);
            },
            closeOnSubmit: true
        }
    };

    static PARTS = {
        form: { template: "systems/neuroshima/templates/apps/vehicle-config.hbs" }
    };

    async _prepareContext() {
        const unifiedVehicleDamage = game.settings.get("neuroshima", "unifiedVehicleDamage");
        const durability = normalizeVehicleDurabilityResults(
            game.settings.get("neuroshima", "vehicleDurabilityResults")
        );
        const damageRows = Object.entries(NEUROSHIMA.vehicleDamageTypes)
            .map(([type, label]) => ({ type, label, ...durability[type] }));
        return { unifiedVehicleDamage, damageRows };
    }
}
