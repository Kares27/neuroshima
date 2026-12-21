import {
    applyCustomGearTypes,
    GEAR_TYPE_KEYS,
    isGearTypeEquippable,
    reconcileGearTypes
} from "../../helpers/item-helper.js";

const { HandlebarsApplicationMixin, ApplicationV2 } = foundry.applications.api;

export const DEFAULT_CURRENCY = {
    name: "Gamble",
    img: "systems/neuroshima/assets/img/banknote.svg",
    abbreviation: "{#}G",
    coinValue: 1,
    exchangeRate: 1,
    primary: true,
    weight: 0
};

/** Use the same money item definitions for new actors and Item Piles. */
export function systemCurrencies() {
    try {
        const saved = JSON.parse(game.settings.get("neuroshima", "currencies") || "[]");
        if (Array.isArray(saved) && saved.length) return saved;
    } catch (error) {
        console.warn("Neuroshima | Invalid currency settings", error);
    }
    return [{ ...DEFAULT_CURRENCY }];
}

export function itemPileCurrencies() {
    return systemCurrencies().map(c => {
        const img = c.img || DEFAULT_CURRENCY.img;
        return {
            type: "item", name: c.name, img,
            abbreviation: c.abbreviation || `{#}${c.name}`,
            primary: !!c.primary,
            exchangeRate: Math.max(0.001, Number(c.exchangeRate) || 1),
            data: { item: {
                name: c.name, type: "money", img,
                system: { coinValue: c.coinValue ?? 1, quantity: 1, weight: c.weight ?? 0 }
            } }
        };
    });
}

export function itemPileSettingsSnapshot() {
    return {
        currencies: JSON.stringify(itemPileCurrencies()),
        previousLabels: Object.values(game.neuroshima.config.gearTypes).map(key => game.i18n.localize(key))
    };
}

/** Synchronize changed settings after a successful save or import. */
export async function syncSavedGearSettings({ currencies, previousLabels }) {
    try {
        await syncItemPileSettings({ currencies: currencies !== JSON.stringify(itemPileCurrencies()), previousLabels });
    } catch (error) {
        console.error("Neuroshima | Item Piles synchronization failed", error);
        ui.notifications.warn(`Item Piles — ${error.message}`);
    }
}

/** Update the module's world settings without replacing its registered integration. */
export async function syncItemPileSettings({ currencies = false, previousLabels = [] } = {}) {
    const api = game.itempiles?.API;
    if (!api || !game.user.isGM) return;
    if (currencies) await api.setCurrencies(itemPileCurrencies());
    const labels = Object.values(game.neuroshima.config.gearTypes).map(key => game.i18n.localize(key));
    const managed = new Set([...labels, ...previousLabels].flatMap(label => [label, "\uFFFF" + label, "\u200A" + label]));
    const existing = game.settings.get("item-piles", "customItemCategories") ?? [];
    const merged = [...existing.filter(label => !managed.has(label)), ...labels.map(label => "\u200A" + label)];
    if (merged.length !== existing.length || merged.some((label, i) => label !== existing[i])) {
        await game.settings.set("item-piles", "customItemCategories", merged);
    }
}

export class CurrencyGearConfig extends HandlebarsApplicationMixin(ApplicationV2) {
    static DEFAULT_OPTIONS = {
        id: "currency-gear-config",
        tag: "form",
        classes: ["neuroshima", "neuroshima-settings", "currency-gear-config"],
        window: {
            title: "NEUROSHIMA.Settings.CurrencyGearConfig.Title",
            resizable: true
        },
        position: {
            width: 740,
            height: 640
        },
        form: {
            handler: async function(event, form, formData) {
                await this._onSubmit(event, form, formData);
            },
            submitOnChange: false,
            closeOnSubmit: true
        },
        actions: {
            addCurrencyRow:    CurrencyGearConfig.prototype._onAddCurrency,
            deleteCurrencyRow: CurrencyGearConfig.prototype._onDeleteCurrency,
            browseCurrencyImg: CurrencyGearConfig.prototype._onBrowseCurrencyImg,
            addGearTypeRow:    CurrencyGearConfig.prototype._onAddGearType,
            deleteGearTypeRow: CurrencyGearConfig.prototype._onDeleteGearType
        }
    };

    static PARTS = {
        form: {
            template: "systems/neuroshima/templates/apps/currency-gear-config.hbs"
        }
    };

    _loadState() {
        return {
            currencies:   systemCurrencies(),
            builtinMods:  this._loadBuiltinMods(),
            customMods:   this._loadCustomMods()
        };
    }

    _loadBuiltinMods() {
        let modifiers = {};
        try { modifiers = JSON.parse(game.settings.get("neuroshima", "gearTypePriceModifiers") || "{}"); } catch(e) {}
        const NEUROSHIMA = game.neuroshima.config;
        const builtinMods = {};
        for (const [key, val] of Object.entries(NEUROSHIMA.gearTypes)) {
            if (key === val) continue;
            const mod = modifiers[key];
            const equippable = isGearTypeEquippable(key);
            if (typeof mod === "number")               builtinMods[key] = { buy: mod,       sell: mod, equippable };
            else if (mod && typeof mod === "object")   builtinMods[key] = { buy: mod.buy ?? 1, sell: mod.sell ?? 1, equippable };
            else                                       builtinMods[key] = { buy: 1, sell: 1, equippable };
        }
        return builtinMods;
    }

    _loadCustomMods() {
        let entries = [];
        let modifiers = {};
        try { entries = JSON.parse(game.settings.get("neuroshima", "customGearTypes") || "[]"); } catch(e) {}
        try { modifiers = JSON.parse(game.settings.get("neuroshima", "gearTypePriceModifiers") || "{}"); } catch(e) {}
        return (Array.isArray(entries) ? entries : []).map(label => {
            const key = String(label ?? "").trim();
            const mod = modifiers[key];
            return {
                key,
                buy: typeof mod === "number" ? mod : mod?.buy ?? 1,
                sell: typeof mod === "number" ? mod : mod?.sell ?? 1,
                equippable: isGearTypeEquippable(key)
            };
        });
    }

    async _prepareContext(options) {
        const state = this._pendingState ?? this._loadState();
        const NEUROSHIMA = game.neuroshima.config;
        const builtinRows = Object.entries(NEUROSHIMA.gearTypes)
            .filter(([key, val]) => key !== val)
            .map(([key, i18nKey]) => ({
                key,
                label: game.i18n.localize(i18nKey),
                buy:   (state.builtinMods[key]?.buy  ?? 1).toFixed(2),
                sell:  (state.builtinMods[key]?.sell ?? 1).toFixed(2),
                equippable: state.builtinMods[key]?.equippable === true
            }));
        const currencies = (state.currencies ?? []).map((c, i) => ({
            idx:          i,
            name:         c.name,
            img:          c.img,
            abbreviation: c.abbreviation,
            coinValue:    c.coinValue ?? 1,
            exchangeRate: c.exchangeRate ?? 1,
            primary:      !!c.primary
        }));
        const customRows = (state.customMods ?? []).map((row, idx) => ({
            idx,
            key: row.key ?? "",
            buy: Number(row.buy ?? 1).toFixed(2),
            sell: Number(row.sell ?? 1).toFixed(2),
            equippable: row.equippable === true
        }));
        const currencyNameLabel  = game.settings.get("neuroshima", "currencyNameLabel")  || "";
        const currencyValueLabel = game.settings.get("neuroshima", "currencyValueLabel") || "";
        return { currencies, builtinRows, customRows, currencyNameLabel, currencyValueLabel };
    }

    _captureState() {
        const fd   = new foundry.applications.ux.FormDataExtended(this.element);
        const data = fd.object;
        const checked = value => value === true || value === "true" || value === "on";

        const primaryIdx = parseInt(data["currPrimary"] ?? "0");
        const currencies = [];
        for (let i = 0; data[`curr.${i}.name`] !== undefined; i++) {
            currencies.push({
                name:         String(data[`curr.${i}.name`]         ?? "").trim(),
                img:          String(data[`curr.${i}.img`]          ?? "").trim(),
                abbreviation: String(data[`curr.${i}.abbreviation`] ?? "").trim(),
                coinValue:    Math.max(1,     parseInt(data[`curr.${i}.coinValue`])    || 1),
                exchangeRate: Math.max(0.001, parseFloat(data[`curr.${i}.exchangeRate`]) || 1),
                weight:       Math.max(0,     parseFloat(data[`curr.${i}.weight`])     || 0),
                primary:      i === primaryIdx
            });
        }
        if (currencies.length && !currencies.some(c => c.primary)) currencies[0].primary = true;

        const NEUROSHIMA = game.neuroshima.config;
        const builtinMods = {};
        for (const [key, val] of Object.entries(NEUROSHIMA.gearTypes)) {
            if (key === val) continue;
            builtinMods[key] = {
                buy:  Math.max(0, parseFloat(data[`builtin.${key}.buy`])  || 1),
                sell: Math.max(0, parseFloat(data[`builtin.${key}.sell`]) || 1),
                equippable: checked(data[`builtin.${key}.equippable`])
            };
        }

        const customMods = [];
        const seenCustomKeys = new Set(GEAR_TYPE_KEYS);
        for (let i = 0; data[`custom.${i}.key`] !== undefined; i++) {
            const key = String(data[`custom.${i}.key`] ?? "").trim();
            if (!key || seenCustomKeys.has(key)) continue;
            seenCustomKeys.add(key);
            customMods.push({
                key,
                buy: Math.max(0, parseFloat(data[`custom.${i}.buy`]) || 1),
                sell: Math.max(0, parseFloat(data[`custom.${i}.sell`]) || 1),
                equippable: checked(data[`custom.${i}.equippable`])
            });
        }

        const currencyNameLabel  = String(data["currencyNameLabel"]  ?? "").trim();
        const currencyValueLabel = String(data["currencyValueLabel"] ?? "").trim();

        return { currencies, builtinMods, customMods, currencyNameLabel, currencyValueLabel };
    }

    async _onRender(context, options) {
        await super._onRender(context, options);
        if (this._pendingScrolls) {
            for (const [sel, top] of Object.entries(this._pendingScrolls)) {
                const el = this.element.querySelector(sel);
                if (el) el.scrollTop = top;
            }
            this._pendingScrolls = null;
        }
    }

    _saveScrolls() {
        const scrolls = {};
        for (const sel of [".config-body", ".cgc-scroll:not(.cgc-geartypes-scroll)", ".cgc-geartypes-scroll"]) {
            const el = this.element?.querySelector(sel);
            if (el) scrolls[sel] = el.scrollTop;
        }
        return scrolls;
    }

    async _onAddCurrency(event, target) {
        const scrolls = this._saveScrolls();
        const state = this._captureState();
        state.currencies.push(foundry.utils.deepClone({ ...DEFAULT_CURRENCY, primary: false }));
        this._pendingState = state;
        const currScroll = this.element?.querySelector(".cgc-scroll:not(.cgc-geartypes-scroll)");
        scrolls[".cgc-scroll:not(.cgc-geartypes-scroll)"] = currScroll ? currScroll.scrollHeight : 0;
        this._pendingScrolls = scrolls;
        this.render();
    }

    async _onDeleteCurrency(event, target) {
        const idx = parseInt(target.dataset.index ?? "-1");
        if (idx < 0) return;
        const scrolls = this._saveScrolls();
        const state = this._captureState();
        state.currencies.splice(idx, 1);
        if (state.currencies.length && !state.currencies.some(c => c.primary)) state.currencies[0].primary = true;
        this._pendingState = state;
        this._pendingScrolls = scrolls;
        this.render();
    }

    async _onBrowseCurrencyImg(event, target) {
        const idx = parseInt(target.dataset.index ?? "-1");
        if (idx < 0) return;
        const current = this.element.querySelector(`input[name="curr.${idx}.img"]`)?.value ?? "";
        new foundry.applications.apps.FilePicker.implementation({
            type: "imagevideo",
            current,
            callback: (path) => {
                const input = this.element.querySelector(`input[name="curr.${idx}.img"]`);
                if (input) input.value = path;
            }
        }).render(true);
    }

    async _onAddGearType() {
        const scrolls = this._saveScrolls();
        const state = this._captureState();
        state.customMods.push({ key: "", buy: 1, sell: 1, equippable: false });
        this._pendingState = state;
        const gearScroll = this.element?.querySelector(".cgc-geartypes-scroll");
        scrolls[".cgc-geartypes-scroll"] = gearScroll ? gearScroll.scrollHeight : 0;
        this._pendingScrolls = scrolls;
        this.render();
    }

    async _onDeleteGearType(event, target) {
        const idx = parseInt(target.dataset.index ?? "-1");
        if (idx < 0) return;
        const state = this._captureState();
        state.customMods.splice(idx, 1);
        this._pendingState = state;
        this._pendingScrolls = this._saveScrolls();
        this.render();
    }

    async _onSubmit(event, form, formData) {
        const state = this._captureState();
        const previous = itemPileSettingsSnapshot();

        await game.settings.set("neuroshima", "currencyNameLabel",  state.currencyNameLabel);
        await game.settings.set("neuroshima", "currencyValueLabel", state.currencyValueLabel);

        await game.settings.set("neuroshima", "currencies", JSON.stringify(state.currencies));

        const allMods = {};
        for (const [key, mod] of Object.entries(state.builtinMods)) allMods[key] = { buy: mod.buy, sell: mod.sell };
        for (const mod of state.customMods) allMods[mod.key] = { buy: mod.buy, sell: mod.sell };
        await game.settings.set("neuroshima", "gearTypePriceModifiers", JSON.stringify(allMods));

        const equippableTypes = {};
        for (const [key, mod] of Object.entries(state.builtinMods)) equippableTypes[key] = mod.equippable === true;
        for (const mod of state.customMods) equippableTypes[mod.key] = mod.equippable === true;
        await game.settings.set("neuroshima", "equippableGearTypes", JSON.stringify(equippableTypes));

        await game.settings.set("neuroshima", "customGearTypes", JSON.stringify(state.customMods.map(mod => mod.key)));

        const NEUROSHIMA = game.neuroshima.config;
        applyCustomGearTypes(NEUROSHIMA, state.customMods.map(mod => mod.key));

        // Persist both equipability changes and the canonical `misc` fallback
        // for Items whose custom category has just been removed.
        await reconcileGearTypes({ equippableTypes });

        await syncSavedGearSettings(previous);

        this._pendingState = null;
        ui.notifications.info(game.i18n.localize("NEUROSHIMA.Settings.CurrencyGearConfig.Saved"));
        foundry.applications.settings.SettingsConfig.reloadConfirm();
    }
}
