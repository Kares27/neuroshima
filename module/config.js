const difficulties = {
    easy: { label: "NEUROSHIMA.Difficulty.Easy", mod: 2, min: -20, max: -1 },
    average: { label: "NEUROSHIMA.Difficulty.Average", mod: 0, min: 0, max: 10 },
    problematic: { label: "NEUROSHIMA.Difficulty.Problematic", mod: -2, min: 11, max: 30 },
    hard: { label: "NEUROSHIMA.Difficulty.Hard", mod: -5, min: 31, max: 60 },
    veryHard: { label: "NEUROSHIMA.Difficulty.VeryHard", mod: -8, min: 61, max: 90 },
    damnHard: { label: "NEUROSHIMA.Difficulty.DamnHard", mod: -11, min: 91, max: 120 },
    luck: { label: "NEUROSHIMA.Difficulty.Luck", mod: -15, min: 121, max: 160 },
    masterful: { label: "NEUROSHIMA.Difficulty.Masterful", mod: -20, min: 161, max: 200 },
    grandmasterful: { label: "NEUROSHIMA.Difficulty.Grandmasterful", mod: -24, min: 201, max: 240 }
};

const bodyLocations = {
    head: { 
        label: "NEUROSHIMA.Location.Head", 
        roll: [1, 2], 
        modifiers: { ranged: 80, melee: 80 } 
    },
    torso: { 
        label: "NEUROSHIMA.Location.Torso", 
        roll: [7, 16], 
        modifiers: { ranged: 20, melee: 60 } 
    },
    rightArm: { 
        label: "NEUROSHIMA.Location.RightArm", 
        roll: [3, 4], 
        modifiers: { ranged: 60, melee: 40 } 
    },
    leftArm: { 
        label: "NEUROSHIMA.Location.LeftArm", 
        roll: [5, 6], 
        modifiers: { ranged: 60, melee: 40 } 
    },
    rightLeg: { 
        label: "NEUROSHIMA.Location.RightLeg", 
        roll: [17, 18], 
        modifiers: { ranged: 40, melee: 40 } 
    },
    leftLeg: { 
        label: "NEUROSHIMA.Location.LeftLeg", 
        roll: [19, 20], 
        modifiers: { ranged: 40, melee: 40 } 
    },
    inne: {
        label: "NEUROSHIMA.Location.Inne",
        roll: null,
        paperDollOnly: true,
        modifiers: { ranged: 0, melee: 0 }
    }
};

export const NEUROSHIMA = {
    lootTypes: [
        "weapon", "grenade", "armor", "gear", "ammo", "magazine",
        "vehicle-mod", "money", "weapon-mod", "armor-mod", "facilities", "container"
    ],
    difficulties: difficulties,
    attributes: {
        
        dexterity: { label: "NEUROSHIMA.Attributes.Dexterity", abbr: "NEUROSHIMA.Attributes.Abbr.Dexterity" },
        perception: { label: "NEUROSHIMA.Attributes.Perception", abbr: "NEUROSHIMA.Attributes.Abbr.Perception" },
        charisma: { label: "NEUROSHIMA.Attributes.Charisma", abbr: "NEUROSHIMA.Attributes.Abbr.Charisma" },
        cleverness: { label: "NEUROSHIMA.Attributes.Cleverness", abbr: "NEUROSHIMA.Attributes.Abbr.Cleverness" },
        constitution: { label: "NEUROSHIMA.Attributes.Constitution", abbr: "NEUROSHIMA.Attributes.Abbr.Constitution" }
    },
    vehicleAttributes: {
        class:        { label: "NEUROSHIMA.Vehicle.Attributes.Class",        abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.Class" },
        agility:      { label: "NEUROSHIMA.Vehicle.Attributes.Agility",      abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.Agility" },
        topSpeed:     { label: "NEUROSHIMA.Vehicle.Attributes.TopSpeed",      abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.TopSpeed" },
        acceleration: { label: "NEUROSHIMA.Vehicle.Attributes.Acceleration",  abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.Acceleration" },
        brakes:       { label: "NEUROSHIMA.Vehicle.Attributes.Brakes",        abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.Brakes" },
        durability:   { label: "NEUROSHIMA.Vehicle.Attributes.Durability",    abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.Durability" },
        efficiency:   { label: "NEUROSHIMA.Vehicle.Attributes.Efficiency",    abbr: "NEUROSHIMA.Vehicle.Attributes.Abbr.Efficiency" }
    },
    vehicleMovementTypes: {
        wheeled:    "NEUROSHIMA.Vehicle.Movement.Wheeled",
        tracked:    "NEUROSHIMA.Vehicle.Movement.Tracked",
        flying:     "NEUROSHIMA.Vehicle.Movement.Flying",
        floating:   "NEUROSHIMA.Vehicle.Movement.Floating",
        hovercraft: "NEUROSHIMA.Vehicle.Movement.Hovercraft"
    },
    vehicleCrewPositions: {
        driver:    "NEUROSHIMA.Vehicle.Position.Driver",
        gunner:    "NEUROSHIMA.Vehicle.Position.Gunner",
        commander: "NEUROSHIMA.Vehicle.Position.Commander",
        passenger: "NEUROSHIMA.Vehicle.Position.Passenger"
    },
    vehicleLocations: {
        front:     "NEUROSHIMA.Vehicle.ArmorLocations.Front",
        rightSide: "NEUROSHIMA.Vehicle.ArmorLocations.RightSide",
        leftSide:  "NEUROSHIMA.Vehicle.ArmorLocations.LeftSide",
        rear:      "NEUROSHIMA.Vehicle.ArmorLocations.Rear",
        bottom:    "NEUROSHIMA.Vehicle.ArmorLocations.Bottom"
    },
    vehicleArmorKeys: ["front", "rightSide", "leftSide", "rear", "bottom"],
    bodyLocations: bodyLocations,
    // Helper accessors for backward compatibility or ease of use
    get locations() {
        return Object.entries(bodyLocations).reduce((obj, [key, data]) => {
            obj[key] = data.label;
            return obj;
        }, {});
    },
    skillConfiguration: {
        dexterity: {
            melee: ["brawl", "handWeapon", "throwing"],
            firearms: ["pistols", "rifles", "machineGuns"],
            ranged: ["bow", "crossbow", "sling"],
            driving: ["car", "truck", "motorcycle"],
            manual: ["pickpocketing", "sleightOfHand", "lockpicking"]
        },
        perception: {
            tracking: ["directionSense", "tracking", "traps"],
            alertness: ["listening", "spotting", "vigilance"],
            stealth: ["sneaking", "hiding", "camouflage"],
            survival: ["hunting", "waterGathering", "terrainKnowledge"]
        },
        charisma: {
            negotiation: ["persuasion", "intimidation", "leadership"],
            empathy: ["emotionPerception", "bluff", "animalCare"],
            willpower: ["painResistance", "steadfastness", "morale"]
        },
        cleverness: {
            medicine: ["woundTreatment", "diseaseTreatment", "firstAid"],
            technology: ["mechanics", "electronics", "computers"],
            equipment: ["heavyMachinery", "combatVehicles", "boats"],
            pyrotechnics: ["gunsmithing", "launchers", "explosives"],
            generalKnowledge1: ["knowledge1", "knowledge2", "knowledge3"],
            generalKnowledge2: ["knowledge4", "knowledge5", "knowledge6"]
        },
        constitution: {
            fitness: ["swimming", "climbing", "stamina"],
            riding: ["horseRiding", "drivingCarriage", "taming"]
        }
    },
    damageTypes: {
        "D": "NEUROSHIMA.Damage.D",
        "L": "NEUROSHIMA.Damage.L",
        "C": "NEUROSHIMA.Damage.C",
        "K": "NEUROSHIMA.Damage.K",
        "sD": "NEUROSHIMA.Damage.sD",
        "sL": "NEUROSHIMA.Damage.sL",
        "sC": "NEUROSHIMA.Damage.sC",
        "sK": "NEUROSHIMA.Damage.sK"
    },
    blastDamageTypes: {
        "none": "NEUROSHIMA.Damage.None",
        "D": "NEUROSHIMA.Damage.D",
        "L": "NEUROSHIMA.Damage.L",
        "C": "NEUROSHIMA.Damage.C",
        "K": "NEUROSHIMA.Damage.K",
        "sD": "NEUROSHIMA.Damage.sD",
        "sL": "NEUROSHIMA.Damage.sL",
        "sC": "NEUROSHIMA.Damage.sC",
        "sK": "NEUROSHIMA.Damage.sK"
    },
    blastDamageTypesFull: {
        "none": "NEUROSHIMA.Damage.None",
        "D": "NEUROSHIMA.Damage.Full.D",
        "L": "NEUROSHIMA.Damage.Full.L",
        "C": "NEUROSHIMA.Damage.Full.C",
        "K": "NEUROSHIMA.Damage.Full.K",
        "sD": "NEUROSHIMA.Damage.Full.sD",
        "sL": "NEUROSHIMA.Damage.Full.sL",
        "sC": "NEUROSHIMA.Damage.Full.sC",
        "sK": "NEUROSHIMA.Damage.Full.sK"
    },
    woundConfiguration: {
        "D": {
            label: "NEUROSHIMA.Damage.D",
            fullLabel: "NEUROSHIMA.Damage.Full.D",
            difficulty: difficulties.average,
            penalties: [5, 10],
            damageHealth: 1,   // Punkty HP
            damagePoints: 1,   // Punkty redukcji pancerza [1]
            isBruise: false
        },
        "L": {
            label: "NEUROSHIMA.Damage.L",
            fullLabel: "NEUROSHIMA.Damage.Full.L",
            difficulty: difficulties.problematic,
            penalties: [15, 30],
            damageHealth: 3,   // Punkty HP
            damagePoints: 2,   // Punkty redukcji pancerza [2]
            isBruise: false
        },
        "C": {
            label: "NEUROSHIMA.Damage.C",
            fullLabel: "NEUROSHIMA.Damage.Full.C",
            difficulty: difficulties.hard,
            penalties: [30, 60],
            damageHealth: 9,   // Punkty HP
            damagePoints: 3,   // Punkty redukcji pancerza [3]
            isBruise: false
        },
        "K": {
            label: "NEUROSHIMA.Damage.K",
            fullLabel: "NEUROSHIMA.Damage.Full.K",
            difficulty: null,
            penalties: [160],
            damageHealth: 27,  // Punkty HP
            damagePoints: 4,   // Punkty redukcji pancerza [4]
            isBruise: false
        },
        "sD": {
            label: "NEUROSHIMA.Damage.sD",
            fullLabel: "NEUROSHIMA.Damage.Full.sD",
            difficulty: difficulties.average,
            penalties: [5, 10],
            damageHealth: 1,   // Punkty HP
            damagePoints: 1,   // Punkty redukcji pancerza [1]
            isBruise: true
        },
        "sL": {
            label: "NEUROSHIMA.Damage.sL",
            fullLabel: "NEUROSHIMA.Damage.Full.sL",
            difficulty: difficulties.problematic,
            penalties: [15, 30],
            damageHealth: 3,   // Punkty HP
            damagePoints: 2,   // Punkty redukcji pancerza [2]
            isBruise: true
        },
        "sC": {
            label: "NEUROSHIMA.Damage.sC",
            fullLabel: "NEUROSHIMA.Damage.Full.sC",
            difficulty: difficulties.hard,
            penalties: [30, 60],
            damageHealth: 9,   // Punkty HP
            damagePoints: 3,   // Punkty redukcji pancerza [3]
            isBruise: true
        },
        "sK": {
            label: "NEUROSHIMA.Damage.sK",
            fullLabel: "NEUROSHIMA.Damage.Full.sK",
            difficulty: null,
            penalties: [160],
            damageHealth: 27,  // Punkty HP
            damagePoints: 4,   // Punkty redukcji pancerza [4]
            isBruise: true
        }
    },
    /** Vehicle-specific damage types (Efficiency/Sprawnosc reduction) */
    get vehicleDamageTypes() {
        return Object.fromEntries(Object.entries(this.vehicleDamageConfiguration).map(([type, { label }]) => [type, label]));
    },
    /** Default vehicle penalties for each outcome of the Durability test. */
    vehicleDamageConfiguration: {
        "VD": {
            label:                "NEUROSHIMA.Vehicle.DamageType.Graze",
            sprawnoscFailed:      1,
            sprawnoscPassed:      0,
            agilityPenaltyFailed: 5,
            agilityPenaltyPassed: 0
        },
        "VL": {
            label:                "NEUROSHIMA.Vehicle.DamageType.Light",
            sprawnoscFailed:      2,
            sprawnoscPassed:      1,
            agilityPenaltyFailed: 20,
            agilityPenaltyPassed: 10
        },
        "VC": {
            label:                "NEUROSHIMA.Vehicle.DamageType.Heavy",
            sprawnoscFailed:      4,
            sprawnoscPassed:      2,
            agilityPenaltyFailed: 40,
            agilityPenaltyPassed: 20
        },
        "VK": {
            label:                "NEUROSHIMA.Vehicle.DamageType.Critical",
            sprawnoscFailed:      6,
            sprawnoscPassed:      6,
            agilityPenaltyFailed: 60,
            agilityPenaltyPassed: 30
        }
    },
    weaponSubtypes: {
        ranged: {
            pistols: "NEUROSHIMA.WeaponSubtype.pistols",
            submachineRifles: "NEUROSHIMA.WeaponSubtype.submachineRifles",
            rifles: "NEUROSHIMA.WeaponSubtype.rifles",
            sniperRifles: "NEUROSHIMA.WeaponSubtype.sniperRifles",
            shotguns: "NEUROSHIMA.WeaponSubtype.shotguns"
        }
    },
    gearTypes: {
        stimulants:  "NEUROSHIMA.GearType.stimulants",
        fuel:        "NEUROSHIMA.GearType.fuel",
        medicine:    "NEUROSHIMA.GearType.medicine",
        electronics: "NEUROSHIMA.GearType.electronics",
        food:        "NEUROSHIMA.GearType.food",
        living:      "NEUROSHIMA.GearType.living",
        services:    "NEUROSHIMA.GearType.services",
        chemicals:   "NEUROSHIMA.GearType.chemicals",
        tools:       "NEUROSHIMA.GearType.tools",
        clothing:    "NEUROSHIMA.GearType.clothing",
        misc:        "NEUROSHIMA.GearType.misc"
    },
    grenadeConstitutionBonuses: [
        { minBuild: 12, maxBuild: 14, bonus: 10 },
        { minBuild: 15, maxBuild: 16, bonus: 20 },
        { minBuild: 17, maxBuild: 99, bonus: 30 }
    ],
    grenadeUseBuildBonus: true,
    grenadeBaseRange: 10,
    grenadeDistanceMultiplier: 3,
    burstLabels: [
        "NEUROSHIMA.Roll.BurstSingle",
        "NEUROSHIMA.Roll.BurstShort",
        "NEUROSHIMA.Roll.BurstLong",
        "NEUROSHIMA.Roll.BurstFull"
    ],
    maneuvers: {
        none: "NEUROSHIMA.Roll.Maneuvers.None",
        charge: "NEUROSHIMA.Roll.Maneuvers.Charge",
        fury: "NEUROSHIMA.Roll.Maneuvers.Fury",
        fullDefense: "NEUROSHIMA.Roll.Maneuvers.FullDefense",
        increasedTempo: "NEUROSHIMA.Roll.Maneuvers.IncreasedTempo"
    },
    vehicleModCategories: {
        modification: "NEUROSHIMA.Vehicle.Mod.Category.Modification",
        armor: "NEUROSHIMA.Vehicle.Mod.Category.Armor"
    },
    damageCategories: {
        physical:  { label: "NEUROSHIMA.DamageCategory.physical",  color: "#888888" },
        explosive: { label: "NEUROSHIMA.DamageCategory.explosive", color: "#ff8800" }
    },
    scriptTriggers: {
        manual: "NEUROSHIMA.Scripts.Trigger.Manual",
        prepareData: "NEUROSHIMA.Scripts.Trigger.PrepareData",
        rollTest: "NEUROSHIMA.Scripts.Trigger.RollTest",
        armorCalculation: "NEUROSHIMA.Scripts.Trigger.ArmorCalculation",
        applyDamage: "NEUROSHIMA.Scripts.Trigger.ApplyDamage",
        equipToggle: "NEUROSHIMA.Scripts.Trigger.EquipToggle"
    },
    weaponModTypeSuggestions: [
        "barrel", "stock", "sight", "grip", "suppressor", "bipod",
        "flashlight", "laser", "magazine", "underbarrel", "other"
    ],
    armorModTypeSuggestions: [
        "plates", "padding", "straps", "helmet", "visor",
        "electronics", "camouflage", "reinforcement", "other"
    ]
};

function painPenaltyRow(settings, type) {
    return NEUROSHIMA.woundConfiguration[type].penalties.map((fallback, index) => {
        const value = settings?.[type]?.[index];
        return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
    });
}

/** Resolve the percentage for each outcome. Critical wounds have no roll. */
export function normalizePainPenalties(settings = {}) {
    return Object.fromEntries(["D", "L", "C", "K"].map(type => [type, painPenaltyRow(settings, type)]));
}

/** Characters and NPCs share penalties for wounds and matching bruises. */
export function getPainPenalties(actor, damageType) {
    const wound = NEUROSHIMA.woundConfiguration[damageType];
    if (!wound || !["character", "npc"].includes(actor.type)) return wound?.penalties;
    const settings = game.settings.get("neuroshima", "painPenalties");
    return painPenaltyRow(settings, damageType.replace(/^s/, ""));
}

/** Original vehicle rules have no graze or critical agility penalty. */
export const LEGACY_VEHICLE_RESULTS = {
    VL: NEUROSHIMA.vehicleDamageConfiguration.VL,
    VC: NEUROSHIMA.vehicleDamageConfiguration.VC,
    VK: { ...NEUROSHIMA.vehicleDamageConfiguration.VK, agilityPenaltyPassed: 0, agilityPenaltyFailed: 0 }
};

const VEHICLE_DURABILITY_FIELDS = [
    "agilityPenaltyPassed", "agilityPenaltyFailed", "sprawnoscPassed", "sprawnoscFailed"
];

/** Only the four-tier vehicle table is editable. */
export function normalizeVehicleDurabilityResults(settings) {
    const table = Object.fromEntries(Object.entries(NEUROSHIMA.vehicleDamageConfiguration).map(([type, defaults]) => {
        const row = settings?.[type] ?? settings?.unified?.[type];
        const outcomes = Object.fromEntries(VEHICLE_DURABILITY_FIELDS.map(field => {
            const value = row?.[field];
            return [field, Number.isSafeInteger(value) && value >= 0 ? value : defaults[field]];
        }));
        return [type, outcomes];
    }));
    // Keep previously edited three-tier values recoverable without applying them to either scale.
    if (settings?.legacy) table.legacy = settings.legacy;
    return table;
}
