import { applyDerivedEffectValue } from "../helpers/foundry-compat.js";
import { NEUROSHIMA } from "../config.js";
import { NeuroshimaScriptRunner } from "../apps/neuroshima-script-engine.js";
import { getBaseReputationCost } from "../helpers/xp.js";
import { getVehicleModSources } from "../helpers/item-helper.js";

function manualPenaltiesField() {
  const fields = foundry.data.fields;
  return new fields.ArrayField(new fields.SchemaField({
    id: new fields.StringField({ required: true, blank: false }),
    label: new fields.StringField({ initial: "", trim: false }),
    value: new fields.NumberField({ required: true, nullable: false, integer: true, initial: 0 })
  }), { initial: [] });
}

/**
 * Data model for Neuroshima Actors.
 */
export class NeuroshimaActorData extends foundry.abstract.TypeDataModel {
  /** Preserve contacts saved before each link had its own relationship. */
  static migrateData(source) {
    if (Array.isArray(source.reputationContacts)) {
      source.reputationContacts = source.reputationContacts.map(entry =>
        typeof entry === "string" ? { id: entry, uuid: entry, relationship: "" }
          : { ...entry, id: entry.id || entry.uuid }
      );
    }
    return super.migrateData(source);
  }

  /** @override */
  static defineSchema() {
    const fields = foundry.data.fields;
    
    // Helper to create attribute field
    const attributeField = () => new fields.NumberField({
      required: true,
      integer: true,
      initial: 6,
      min: 0,
      max: 40
    });

    // Helper to create modifier field
    const modifierField = () => new fields.NumberField({
      required: true,
      integer: true,
      initial: 0
    });

    // Helper to create skill field
    const skillField = () => new fields.SchemaField({
      value: new fields.NumberField({ required: true, integer: true, initial: 0, min: 0, max: 20 }),
      label: new fields.StringField({ initial: "" }) // Used for Knowledge skills
    });

    const skillMap = {};
    const skillBonusMap = {};
    const specializationMap = {};
    for (const attr of Object.values(NEUROSHIMA.skillConfiguration)) {
      for (const [specKey, specSkills] of Object.entries(attr)) {
        specializationMap[specKey] = new fields.BooleanField({ initial: false });
        for (const skill of specSkills) {
          skillMap[skill] = skillField();
          skillBonusMap[skill] = new fields.NumberField({ required: true, integer: true, initial: 0 });
        }
      }
    }

    return {
      manualPenalties: manualPenaltiesField(),
      specialization: new fields.StringField({ initial: "" }),
      origin: new fields.StringField({ initial: "" }),
      profession: new fields.StringField({ initial: "" }),
      xp: new fields.SchemaField({
        // Prepared balance may be negative when a character deliberately
        // spends more XP than is currently available.
        current: new fields.NumberField({ integer: true, initial: 0 }),
        spent: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
        total: new fields.NumberField({ integer: true, initial: 0, min: 0 })
      }),
      attributes: new fields.SchemaField({
        dexterity: attributeField(),
        perception: attributeField(),
        charisma: attributeField(),
        cleverness: attributeField(),
        constitution: attributeField()
      }),
      modifiers: new fields.SchemaField({
        dexterity: modifierField(),
        perception: modifierField(),
        charisma: modifierField(),
        cleverness: modifierField(),
        constitution: modifierField()
      }),
      bonuses: new fields.SchemaField({
        dexterity: modifierField(),
        perception: modifierField(),
        charisma: modifierField(),
        cleverness: modifierField(),
        constitution: modifierField()
      }),
      attributeBonuses: new fields.SchemaField({
        dexterity: modifierField(),
        perception: modifierField(),
        charisma: modifierField(),
        cleverness: modifierField(),
        constitution: modifierField()
      }),
      skills: new fields.SchemaField(skillMap),
      skillBonuses: new fields.SchemaField(skillBonusMap),
      specializations: new fields.SchemaField(specializationMap),
      lastRoll: new fields.SchemaField({
        modifier: new fields.NumberField({ integer: true, initial: 0 }),
        baseDifficulty: new fields.StringField({ initial: "average" }),
        useArmorPenalty: new fields.BooleanField({ initial: true }),
        useWoundPenalty: new fields.BooleanField({ initial: true }),
        isOpen: new fields.BooleanField({ initial: true })
      }),
      lastWeaponRoll: new fields.SchemaField({
        percentageModifier: new fields.NumberField({ integer: true, initial: 0 }),
        difficulty: new fields.StringField({ initial: "average" }),
        fireRate: new fields.NumberField({ integer: true, initial: 1, min: 1 }),
        useArmorPenalty: new fields.BooleanField({ initial: true }),
        useWoundPenalty: new fields.BooleanField({ initial: true }),
        isOpen: new fields.BooleanField({ initial: false })
      }),
      notes: new fields.HTMLField({ initial: "" }),
      // Reputation relations and fame can be negative. Keeping the source
      // fields signed also lets every numeric Active Effect mode operate
      // without schema validation fighting the prepared value.
      reputation: new fields.NumberField({ required: true, integer: true, initial: 0 }),
      reputationContacts: new fields.ArrayField(new fields.SchemaField({
        id: new fields.StringField({ required: true, blank: false, initial: () => foundry.utils.randomID() }),
        uuid: new fields.StringField({ required: true, blank: false }),
        relationship: new fields.StringField({ initial: "" })
      }), { initial: [] }),
      fame: new fields.NumberField({ required: true, integer: true, initial: 0, min: -40, max: 40 }),
      reputationBonus: new fields.NumberField({ required: true, integer: true, initial: 0 }),
      fameBonus: new fields.NumberField({ required: true, integer: true, initial: 0 }),
      // Prepared-only purchase price. Reset from the world setting on every
      // preparation, then modified by Active Effect scripts through args.reputation.
      reputationCost: new fields.NumberField({ required: true, integer: true, initial: 25, min: 0 }),
      hp: new fields.SchemaField({
        value: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
        max: new fields.NumberField({ integer: true, initial: 27, min: 1 })
      }),
      combat: new fields.SchemaField({
        meleeInitiative:   new fields.NumberField({ integer: true, initial: 0 }),
        armorPenaltyBonus: new fields.NumberField({ integer: true, initial: 0 }),
        effectPenalty:     new fields.NumberField({ integer: true, initial: 0 })
      }),
      movement: new fields.NumberField({ integer: true, initial: 2, min: 0 }),
      healingRate: new fields.NumberField({ integer: true, initial: 5, min: 1, max: 100 }),
      armorBonus: new fields.SchemaField({
        all:      new fields.NumberField({ initial: 0 }),
        head:     new fields.NumberField({ initial: 0 }),
        torso:    new fields.NumberField({ initial: 0 }),
        rightArm: new fields.NumberField({ initial: 0 }),
        leftArm:  new fields.NumberField({ initial: 0 }),
        rightLeg: new fields.NumberField({ initial: 0 }),
        leftLeg:  new fields.NumberField({ initial: 0 })
      }),
      radiationResistance: new fields.NumberField({ integer: true, initial: 0 }),
      maxLoad: new fields.NumberField({ required: true, initial: 0, min: 0 }),
      isBerserker: new fields.BooleanField({ initial: false }),
      encumbrance: new fields.SchemaField({
        value: new fields.NumberField({ initial: 0, min: 0 }),
        max: new fields.NumberField({ initial: 0, min: 0 }),
        pct: new fields.NumberField({ initial: 0, min: 0, max: 100 }),
        enabled: new fields.BooleanField({ initial: true })
      }),
      xpLog: new fields.ArrayField(new fields.SchemaField({
        id:            new fields.StringField({ required: true }),
        date:          new fields.StringField({ initial: "" }),
        description:   new fields.StringField({ initial: "" }),
        cost:          new fields.NumberField({ integer: true, initial: 0 }),
        xpBefore:      new fields.NumberField({ integer: true, initial: 0 }),
        xpAfter:       new fields.NumberField({ integer: true, initial: 0 }),
        previousValue: new fields.NumberField({ nullable: true, initial: null }),
        fieldPath:     new fields.StringField({ initial: "" }),
        operation:     new fields.StringField({ initial: "" }),
        documentUuid:  new fields.StringField({ initial: "" })
      }), { initial: [] })
    };
  }

  /** @override */
  prepareBaseData() {
    for (const key of Object.keys(this.bonuses)) {
      this.bonuses[key] = 0;
    }
    for (const key of Object.keys(this.attributeBonuses)) {
      this.attributeBonuses[key] = 0;
    }
    if (this.armorBonus) {
      for (const key of Object.keys(this.armorBonus)) {
        this.armorBonus[key] = 0;
      }
    }
    if (this.skillBonuses) {
      for (const key of Object.keys(this.skillBonuses)) {
        this.skillBonuses[key] = 0;
      }
    }
    if (this.combat) {
      this.combat.armorPenaltyBonus = 0;
      this.combat.effectPenalty = 0;
    }
    this.reputationBonus = 0;
    this.fameBonus = 0;
    this.reputationCost = getBaseReputationCost();
  }

  /**
   * Shared preparation logic for attributes and combat stats.
   * @protected
   */
  _prepareSharedData() {
      const system = this;
      const actor = this.parent;
      const items = actor?.items ? Array.from(actor.items) : [];

      // 1. Attribute Totals and Thresholds
      this.attributeTotals = {};
      this.thresholds = {};
      const attributeKeys = system.attributes ? Object.keys(system.attributes) : [];
      
      for (let key of attributeKeys) {
          const attrValue = Number(system.attributes[key]) || 0;
          const attrBonus = Number(system.attributeBonuses?.[key]) || 0;
          const modValue = Number(system.modifiers[key]) || 0;
          const totalValue = attrValue + modValue + attrBonus;
          
          this.attributeTotals[key] = totalValue;
          this.thresholds[key] = {};
          for (let [diffKey, diffValue] of Object.entries(NEUROSHIMA.difficulties)) {
              this.thresholds[key][diffKey] = totalValue + (diffValue.mod || 0);
          }
      }
      NeuroshimaScriptRunner.executeEventSync("computeCharacteristics", {
        actor,
        preparedData: system,
        characteristics: this.attributeTotals,
        thresholds: this.thresholds
      });

      // 2. Skill Totals (base + effect bonus)
      this.skillTotals = {};
      for (const key of Object.keys(system.skills ?? {})) {
          const base  = Number(system.skills[key]?.value) || 0;
          const bonus = Number(system.skillBonuses?.[key]) || 0;
          this.skillTotals[key] = base + bonus;
      }

      // 3. Combat Stats (Penalties and Damage)
      const damageArgs = {
        actor,
        preparedData: system,
        wounds: items.filter(item => item.type === "wound"),
        combat: this.combat
      };
      NeuroshimaScriptRunner.executeEventSync("preWoundCalc", damageArgs);
      const combatUpdates = {
          totalWoundPenalty: items.reduce((total, i) => {
              if (i.type === "wound" && i.system.isActive) return total + (i.system.penalty || 0);
              return total;
          }, 0),
          totalDamagePoints: items.reduce((total, i) => {
              if (i.type === "wound" && i.system.isActive) {
                  const type = i.system.damageType;
                  const points = NEUROSHIMA.woundConfiguration[type]?.damageHealth || 0;
                  return total + points;
              }
              return total;
          }, 0)
      };

      // Safely merge into combat object
      if (!this.combat) this.combat = {};
      for (let [key, value] of Object.entries(combatUpdates)) {
          this.combat[key] = value;
      }
      damageArgs.combat = this.combat;
      NeuroshimaScriptRunner.executeEventSync("woundCalc", damageArgs);
      NeuroshimaScriptRunner.executeEventSync("calculateSize", {
        actor,
        preparedData: system,
        size: system.size
      });
      const armorArgs = {
        actor,
        preparedData: system,
        armor: items.filter(item => item.type === "armor"),
        combat: this.combat
      };
      NeuroshimaScriptRunner.executeEventSync("preAPCalc", armorArgs);
      this.combat.totalArmorPenalty = items.reduce((total, item) => {
        if (item.type === "armor" && item.system.equipped) {
          return total + (item.system.armor?.penalty || 0);
        }
        return total;
      }, 0) + (Number(system.combat?.armorPenaltyBonus) || 0);
      NeuroshimaScriptRunner.executeEventSync("APCalc", {
        ...armorArgs,
        combat: this.combat
      });
  }

  _applyPostDerivedActiveEffectValue(key, baseValue) {
    return applyDerivedEffectValue(this.parent, key, baseValue);
  }

  /** @override */
  prepareDerivedData() {
    if (!game.settings || !game.settings.settings?.has("neuroshima.enableEncumbrance")) return;

    try {
      if (this.xp) {
        const total = Number(this.xp.total) || 0;
        const spent = Number(this.xp.spent) || 0;
        this.xp.current = total - spent;
      }
    } catch (err) {
      if (game.settings.get("neuroshima", "debugMode")) console.error("Neuroshima 1.5 | Error in prepareDerivedData (xp):", err);
    }
  }

  _preparePostEffects() {
    if (!game.settings || !game.settings.settings?.has("neuroshima.enableEncumbrance")) return;

    const system = this;
    const actor = this.parent;

    try {
      this._prepareSharedData();

      const enableEncumbrance = game.settings.get("neuroshima", "enableEncumbrance") ?? true;
      const baseEnc = game.settings.get("neuroshima", "baseEncumbrance") ?? 20;
      const useConBonus = game.settings.get("neuroshima", "useConstitutionBonus") ?? true;
      const threshold = game.settings.get("neuroshima", "encumbranceThreshold") ?? 10;
      const interval = game.settings.get("neuroshima", "encumbranceBonusInterval") ?? 2;
      const bonusValue = game.settings.get("neuroshima", "encumbranceBonusValue") ?? 5;

      system.encumbrance.enabled = enableEncumbrance;

      if (enableEncumbrance) {
          const manualMax = Number(system.maxLoad) || 0;
          let maxWeight = 0;

          if (manualMax > 0) {
              maxWeight = manualMax;
          } else {
              const conValue =
                  (Number(system.attributes.constitution) || 0) +
                  (Number(system.attributeBonuses?.constitution) || 0) +
                  (Number(system.modifiers.constitution) || 0) +
                  (Number(system.bonuses?.constitution) || 0);

              maxWeight = baseEnc;

              if (useConBonus && conValue > threshold && interval > 0) {
                  const bonusSteps = Math.floor((conValue - threshold) / interval);
                  maxWeight += Math.max(0, bonusSteps * bonusValue);
              }
          }

          const baseMax = parseFloat((maxWeight || 20).toFixed(2));
          const finalMax = this._applyPostDerivedActiveEffectValue(
              "system.encumbrance.max",
              baseMax
          );

          system.encumbrance.max = parseFloat(Math.max(0, finalMax).toFixed(2));
      } else {
          system.encumbrance.max = 999;
      }

      const totalWeight = (actor?.items || []).reduce((total, item) => total + (parseFloat(item.system?.totalWeight) || 0), 0);
      system.encumbrance.value = parseFloat((totalWeight || 0).toFixed(2));
      system.encumbrance.pct = system.encumbrance.max > 0 ? Math.min(100, (system.encumbrance.value / system.encumbrance.max) * 100) : 0;

      let color = "#3a8c3a";
      if (system.encumbrance.value >= system.encumbrance.max) color = "#9c2a2a";
      else if (system.encumbrance.pct >= 75) color = "#a05800";
      else if (system.encumbrance.pct >= 50) color = "#8c8000";
      system.encumbrance.color = color;
      NeuroshimaScriptRunner.executeEventSync("computeEncumbrance", {
        actor,
        preparedData: system,
        encumbrance: system.encumbrance
      });

    } catch (err) {
      if (game.settings.get("neuroshima", "debugMode")) console.error("Neuroshima 1.5 | Error in _preparePostEffects:", err);
    }
  }
}

/**
 * Data model for NPC actors (named non-player characters).
 */
export class NeuroshimaNPCData extends NeuroshimaActorData {
  /** @override */
  static defineSchema() {
    const schema = super.defineSchema();
    const fields = foundry.data.fields;
    
    // Add threat field
    schema.threat = new fields.StringField({ initial: "" });
    
    return schema;
  }

}

/**
 * Data model for Creature actors (animals, mutants, monsters).
 * Creatures use the full attribute set but have natural armor instead of item armor,
 * and their HP capacity is fixed at 27 points (= 1 Critical wound).
 */
export class NeuroshimaCreatureData extends NeuroshimaActorData {
  /** @override */
  static defineSchema() {
    const parentSchema = super.defineSchema();
    const fields = foundry.data.fields;

    /** Per-body-part natural armor entry. */
    const naturalArmorPart = () => new fields.SchemaField({
      reduction:  new fields.NumberField({ initial: 0, min: 0, step: 0.5 }),
      hitPenalty: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      weakPoint:  new fields.BooleanField({ initial: false })
    });

    return {
      ...parentSchema,
      aggression:   new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      movement:     new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      experience: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      kondycja:   new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      naturalArmorReduction: new fields.NumberField({ initial: 0, min: 0, step: 0.5 }),
      naturalArmor: new fields.SchemaField({
        head:     naturalArmorPart(),
        torso:    naturalArmorPart(),
        rightArm: naturalArmorPart(),
        leftArm:  naturalArmorPart(),
        rightLeg: naturalArmorPart(),
        leftLeg:  naturalArmorPart()
      }),
      lastRoll: new fields.SchemaField({
        modifier:        new fields.NumberField({ integer: true, initial: 0 }),
        baseDifficulty:  new fields.StringField({ initial: "average" }),
        useArmorPenalty: new fields.BooleanField({ initial: false }),
        useWoundPenalty: new fields.BooleanField({ initial: true }),
        isOpen:          new fields.BooleanField({ initial: true })
      }),
      lastWeaponRoll: new fields.SchemaField({
        percentageModifier: new fields.NumberField({ integer: true, initial: 0 }),
        difficulty:         new fields.StringField({ initial: "average" }),
        fireRate:           new fields.NumberField({ integer: true, initial: 1, min: 1 }),
        useArmorPenalty:    new fields.BooleanField({ initial: false }),
        useWoundPenalty:    new fields.BooleanField({ initial: true }),
        isOpen:             new fields.BooleanField({ initial: false })
      }),
      combat: new fields.SchemaField({
        meleeInitiative: new fields.NumberField({ integer: true, initial: 0 })
      }),
      maxLoad: new fields.NumberField({ required: true, initial: 0, min: 0 }),
      notes: new fields.HTMLField({ initial: "" })
    };
  }

  /** @override */
  prepareDerivedData() {
    try {
      this.combat.maxHP = 27;
    } catch (err) {
      if (game.settings.get("neuroshima", "debugMode")) console.error("Creature prepareDerivedData error:", err);
    }
  }
}

/** A group references individual actors and owns its equipment and reputation items. */
export class GroupData extends foundry.abstract.TypeDataModel {
  static defineSchema() {
    const fields = foundry.data.fields;
    return {
      members: new fields.ArrayField(new fields.StringField({ required: true, blank: false }), { initial: [] }),
      fame: new fields.NumberField({ required: true, integer: true, initial: 0, min: -40, max: 40 }),
      description: new fields.HTMLField({ initial: "" })
    };
  }
}

/** Encounter roster. Loot is stored as embedded Items. */
export class EncounterData extends foundry.abstract.TypeDataModel {
  static defineSchema() {
    const fields = foundry.data.fields;
    return {
      consumePlacedTokens: new fields.BooleanField({ initial: false }),
      members: new fields.ArrayField(new fields.SchemaField({
        actorUuid: new fields.StringField({ required: true, blank: false }),
        count: new fields.NumberField({ required: true, integer: true, min: 1, initial: 1 })
      }), { initial: [] }),
      description: new fields.HTMLField({ initial: "" })
    };
  }
}

/** Data model for shelters, bases and hideouts. */
export class HomeBaseData extends foundry.abstract.TypeDataModel {
  /** @override */
  static defineSchema() {
    const fields = foundry.data.fields;
    return {
      subtype: new fields.StringField({ initial: "" }),
      residentMembers: new fields.ArrayField(new fields.SchemaField({
        actorId: new fields.StringField({ initial: "", required: true })
      }), { initial: [] }),
      residents: new fields.SchemaField({
        max: new fields.NumberField({ required: true, integer: true, initial: 10, min: 0 })
      }),
      maxLoad: new fields.NumberField({ required: true, initial: 500, min: 0 }),
      notes: new fields.HTMLField({ initial: "" })
    };
  }
}

/**
 * Data model for Vehicle actors (cars, trucks, bikes, etc.).
 */
export class NeuroshimaVehicleData extends foundry.abstract.TypeDataModel {
  /** @override */
  static defineSchema() {
    const fields = foundry.data.fields;

    const attrField = () => new fields.NumberField({ required: true, integer: true, initial: 0, min: 0 });
    const modField  = () => new fields.NumberField({ required: true, integer: true, initial: 0 });
    const attributeFields = createField => new fields.SchemaField(Object.fromEntries(
      Object.keys(NEUROSHIMA.vehicleAttributes).map(key => [key, createField()])
    ));
    const armorLocationField = () => new fields.SchemaField({
      reduction: new fields.NumberField({ initial: 0, min: 0, step: 0.5 }),
      hitPenalty: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      weakPoint: new fields.BooleanField({ initial: false }),
      resistances: new fields.ObjectField({ initial: {} })
    });

    return {
      manualPenalties: manualPenaltiesField(),
      vehicleType: new fields.StringField({ initial: "" }),
      attributes: attributeFields(attrField),
      modifiers: attributeFields(modField),
      bonuses: attributeFields(modField),
      attributeBonuses: attributeFields(modField),
      crew: new fields.SchemaField({
        current: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
        max:     new fields.NumberField({ integer: true, initial: 2, min: 0 })
      }),
      passengers: new fields.SchemaField({
        current: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
        max:     new fields.NumberField({ integer: true, initial: 4, min: 0 })
      }),
      crewMembers: new fields.ArrayField(new fields.SchemaField({
        actorId:  new fields.StringField({ initial: "", required: true }),
        // World Actors use Actor.<id>; unlinked Tokens store the UUID of their
        // synthetic Actor (Scene.<scene>.Token.<token>.Actor).
        actorUuid: new fields.StringField({ initial: "" }),
        role:     new fields.StringField({ initial: "passenger" }),
        exposed:  new fields.BooleanField({ initial: false })
      }), { initial: [] }),
      movement: new fields.StringField({ initial: "wheeled" }),
      fuelType: new fields.StringField({ initial: "" }),
      fuel: new fields.SchemaField({
        value: new fields.NumberField({ integer: true, initial: 0, min: 0 }),
        max:   new fields.NumberField({ integer: true, initial: 0, min: 0 })
      }),
      cost:  new fields.NumberField({ integer: true, initial: 0, min: 0 }),
      notes: new fields.HTMLField({ initial: "" }),

      lastRoll: new fields.SchemaField({
        modifier:        modField(),
        baseDifficulty:  new fields.StringField({ initial: "average" }),
        isOpen:          new fields.BooleanField({ initial: false }),
        rollMode:        new fields.StringField({ initial: "roll" })
      }, { required: false }),
      armorBonus: new fields.SchemaField({
        all:       new fields.NumberField({ initial: 0 }),
        front:     new fields.NumberField({ initial: 0 }),
        rightSide: new fields.NumberField({ initial: 0 }),
        leftSide:  new fields.NumberField({ initial: 0 }),
        rear:      new fields.NumberField({ initial: 0 }),
        bottom:    new fields.NumberField({ initial: 0 })
      }),
      maxLoad: new fields.NumberField({ required: true, initial: 100, min: 0 }),

      /** Per-section vehicle armor plate */
      armor: new fields.SchemaField(Object.fromEntries(NEUROSHIMA.vehicleArmorKeys.map(key => [key, armorLocationField()])))
    };
  }

  /** Return the current value after manual modifiers, effects and installed modifications. */
  getAttributeTotal(key) {
    const installed = getVehicleModSources(this.parent, system => system.attributeDeltas?.[key]);
    return (this.attributes?.[key] ?? 0)
      + (this.modifiers?.[key] ?? 0)
      + (this.attributeBonuses?.[key] ?? 0)
      + (this.bonuses?.[key] ?? 0)
      + installed.reduce((sum, source) => sum + source.value, 0);
  }

  get effectiveFuelCapacity() {
    return this.#getCapacity(this.fuel.max, "fuelCapacityDelta");
  }

  get effectiveMaxLoad() {
    return this.#getCapacity(this.maxLoad, "maxLoadDelta");
  }

  #getCapacity(base, deltaField) {
    const installed = getVehicleModSources(this.parent, system => system[deltaField]);
    return Math.max(0, installed.reduce((total, source) => total + source.value, base));
  }

  /** @override */
  prepareBaseData() {
    for (const key of Object.keys(this.bonuses)) {
      this.bonuses[key] = 0;
    }
    for (const key of Object.keys(this.attributeBonuses)) {
      this.attributeBonuses[key] = 0;
    }
    for (const key of Object.keys(this.armorBonus)) {
      this.armorBonus[key] = 0;
    }
  }
}
