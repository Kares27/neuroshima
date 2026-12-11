import { VEHICLE_DAMAGE_PROFILES, normalizeVehicleDurabilityResults } from "../../config.js";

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
                await game.settings.set("neuroshima", "vehicleDurabilityResults", normalizeVehicleDurabilityResults(durability));
                await game.settings.set("neuroshima", "unifiedVehicleDamage", unifiedVehicleDamage === true);
            },
            closeOnSubmit: true
        }
    };

    static PARTS = {
        form: { template: "systems/neuroshima/templates/apps/vehicle-config.hbs" }
    };

    async _prepareContext() {
        const durability = normalizeVehicleDurabilityResults(game.settings.get("neuroshima", "vehicleDurabilityResults"));
        const damageProfiles = Object.entries(VEHICLE_DAMAGE_PROFILES).map(([scale, config]) => ({
            scale,
            label: scale === "unified" ? "NEUROSHIMA.Settings.VehicleConfig.UnifiedScale" : "NEUROSHIMA.Settings.VehicleConfig.LegacyScale",
            rows: Object.entries(config).map(([type, { label }]) => ({ type, label, ...durability[scale][type] }))
        }));
        return { unifiedVehicleDamage: game.settings.get("neuroshima", "unifiedVehicleDamage"), damageProfiles };
    }
}
