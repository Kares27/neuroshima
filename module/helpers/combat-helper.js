/** Combat, beast abilities, required tests and damage. */
import { getArmorRating, armorLocationProtects, applyArmorDurabilityWear, reverseArmorDurabilityWear, collectArmorDurabilityWear, ArmorDurabilityBatch, clampArmor, getEffectiveArmorResistances } from "./item-helper.js";
import { applyMessageMode } from "./foundry-compat.js";
import { NEUROSHIMA, VEHICLE_DAMAGE_PROFILES, normalizeVehicleDurabilityResults } from "../config.js";
import { NeuroshimaChatMessage } from "../documents/chat-message.js";
import { NeuroshimaScriptRunner } from "../apps/neuroshima-script-engine.js";
import { AttributeTest, RangedWeaponTest, SkillTest } from "../tests.mjs";

/** Required tests use two successes when closed, or their configured threshold when open. */
export function requiredTestSuccesses(data = {}) {
  if (data.isOpen !== true) return 2;
  const value = Number(data.requiredSuccesses);
  return Number.isFinite(value) ? Math.max(1, Math.trunc(value)) : 1;
}

export function requiredTestPassed(data, result = {}) {
  const points = Number(result.successPoints ?? result.successes);
  if (!Number.isFinite(points)) return result.isSuccess === true;
  return points >= requiredTestSuccesses(data);
}

/** Convert legacy overlapping outcome lists into one choice per linked effect. */
export function normalizeRequiredEffects(activity = {}) {
  const ids = [...new Set([...(activity.testEffectIds ?? []), ...(activity.effectIds ?? []),
    ...(activity.onFailureEffectIds ?? []), ...(activity.alwaysEffectIds ?? [])])];
  const result = { testEffectIds: ids, effectIds: [], onFailureEffectIds: [], alwaysEffectIds: [] };
  for (const id of ids) {
    const success = activity.effectIds?.includes(id);
    const failure = activity.onFailureEffectIds?.includes(id);
    if (activity.alwaysEffectIds?.includes(id) || (success && failure) || (!success && !failure)) result.alwaysEffectIds.push(id);
    else if (success) result.effectIds.push(id);
    else result.onFailureEffectIds.push(id);
  }
  return result;
}

/** Category predicates are the only runtime distinction between creature abilities. */
export const isBeastAbility = item => item?.type === "beast-ability";
export const isBeastSegment = item => isBeastAbility(item) && item.system?.abilityCategory === "segment";
export const isBeastAction = item => isBeastAbility(item) && !isBeastSegment(item);

/** Each beast action or segment Item defines one activity. */
export function beastActivities(item) {
  if (!item) return [];
  if (!isBeastAbility(item)) return Array.from(item.system?.activities ?? []);
  const legacy = item.system?.legacyActivities?.length ? item.system.legacyActivities
    : item._source?.system?.activities ?? item.system?.activities;
  if (Array.isArray(legacy) && legacy.length) return legacy;
  const system = item.system?.toObject?.(false) ?? item.system ?? {};
  return [{ ...system, costType: isBeastSegment(item) ? "segment" : "success", id: system.id || item.id, name: item.name, img: item.img }];
}

/** Shared roll profile for the creature's entire action table. */
export function createBeastCombatWeapon(actor) {
  return {
    id: null, uuid: null, isSynthetic: true, isBeastCombat: true, beastItemId: null,
    name: game.i18n.localize("NEUROSHIMA.BeastAction.Label"), img: actor.img, type: "weapon",
    system: {
      weaponType: "melee", attribute: "dexterity", skill: "experience",
      attackBonus: 0, defenseBonus: 0, weaponModifier: 0,
      damageMelee1: "D", damageMelee2: "D", damageMelee3: "D",
      requiredBuild: 0, piercing: 0, magazine: null, jamming: 20
    }
  };
}

/** Older chat cards may still refer to the original package Item ID. */
export function resolveBeastActionItem(actor, itemId, activityId) {
  const original = actor.items.get(itemId);
  if (beastActivities(original).some(activity => activity.id === activityId)) return original;
  return actor.items.find(item => item.type === original?.type &&
    ["beastAbilityOrigin", "beastSegmentOrigin", "beastActionOrigin"].some(flag =>
      item.getFlag("neuroshima", flag) === `${original?.uuid}#${activityId}`)) ?? null;
}

/** Build flat item data without discarding shared resources, tests or embedded effects. */
export function flattenBeastItem(source, activity = {}) {
  const data = structuredClone(source);
  data.name = activity.name || source.name;
  data.img = activity.img || source.img;
  const legacy = source.system?.activities?.length || source.system?.legacyActivities?.length;
  // A hydrated package exposes its first activity at the root. Other activities must
  // inherit only the original shared fields, not that first activity's tests or attacks.
  const shared = legacy ? {
    description: source.system?.description ?? "",
    resources: structuredClone(source.system?.resources ?? []),
    tests: structuredClone(source.system?.tests ?? {}),
    abilityCategory: source.system?.abilityCategory ?? "action"
  } : data.system;
  data.system = { ...shared, ...structuredClone(activity) };
  delete data.system.activities;
  delete data.system.legacyActivities;
  delete data.system.name;
  delete data.system.img;
  data.system.id = activity.id || data.system.id || source._id;
  data.system.description = activity.description || source.system?.description || "";
  data.system.costType = source.system?.abilityCategory === "segment" ? "segment" : "success";
  if (source.system?.abilityCategory === "segment" && !data.system.fireModes) data.system.fireModes = { all: true };
  return data;
}

const migrating = new WeakSet();

/** Split old packages, keeping the original Item ID for the first activity.
 * Child provenance makes retries safe if a previous run stopped partway through.
 */
export async function migrateBeastItem(item) {
  if (!isBeastAbility(item) || migrating.has(item)) return 0;
  const source = item.toObject();
  const stored = source.system?.activities?.length ? source.system.activities : source.system?.legacyActivities;
  if (!Array.isArray(stored) || !stored.length) return 0;
  const legacy = stored.map((activity, index) => ({ ...activity, id: activity.id || `${item.id}-${index}` }));
  migrating.add(item);
  try {
    const collection = item.parent?.items ?? item.collection;
    const originFlag = "beastAbilityOrigin";
    for (const activity of legacy.slice(1)) {
      const provenance = `${item.uuid}#${activity.id}`;
      if (collection?.some(existing => [originFlag, "beastSegmentOrigin", "beastActionOrigin"]
        .some(flag => existing.getFlag("neuroshima", flag) === provenance))) continue;
      const data = flattenBeastItem(source, activity);
      delete data._id;
      if (data.flags?.neuroshima) delete data.flags.neuroshima.meleeActivities;
      data.flags ??= {};
      data.flags.neuroshima ??= {};
      data.flags.neuroshima[originFlag] = provenance;
      const created = await item.constructor.create(data, { parent: item.parent, pack: item.pack, keepEmbeddedIds: true });
      if (!created) throw new Error(`Cannot split beast item ${item.uuid}`);
    }
    const first = flattenBeastItem(source, legacy[0]);
    const update = { name: first.name, img: first.img,
      "system.legacyActivities": [], "system.-=activities": null,
      "flags.neuroshima.-=meleeActivities": null };
    for (const [key, value] of Object.entries(first.system)) update[`system.${key}`] = value;
    await item.update(update);
    return legacy.length;
  } finally {
    migrating.delete(item);
  }
}

/** Weapon-roll profile for one segment Item; the Item remains the effect source. */
export function createBeastSegmentWeapon(actor, item, act = beastActivities(item)[0] ?? {}) {
  const isMeleeAct = (act.weaponType || "melee") === "melee";
  const fallbackDmg = act.damage || "D";
  return {
    id: item.id,
    beastItemId: item.id,
    beastActivityId: act.id,
    name: act.name || item.name,
    img: act.img || item.img,
    type: "weapon", actor, isSynthetic: true,
    system: {
      weaponType: act.weaponType || "melee",
      attribute: (act.attribute || "dexterity"),
      skill: act.skillMode === "none" ? null : "experience",
      attackBonus:    act.attackBonus    ?? 0,
      defenseBonus:   act.defenseBonus   ?? 0,
      weaponModifier: act.weaponModifier  ?? 0,
      requiredBuild:  act.requiredBuild   ?? 0,
      damageCategory: act.damageCategory || "physical",
      damageMelee1: isMeleeAct ? (act.damage1 || fallbackDmg) : fallbackDmg,
      damageMelee2: isMeleeAct ? (act.damage2 || fallbackDmg) : fallbackDmg,
      damageMelee3: isMeleeAct ? (act.damage3 || fallbackDmg) : fallbackDmg,
      damageRanged: fallbackDmg,
      damage:       fallbackDmg,
      rangedSubtype: act.rangedSubtype || "pistols",
      fireRate:      act.fireRate      ?? 0,
      fireModes: act.fireModes ?? { all: true },
      fireModeModifiers: act.fireModeModifiers ?? {},
      piercing:      act.piercing      ?? 0,
      magazine: null,
      jamming:  act.jamming ?? 20,
      skipMagazineCheck: true
    }
  };
}

/** Blast attacks keep the segment's test settings and source identity. */
export function createBeastSegmentGrenade(actor, item, act = beastActivities(item)[0] ?? {}) {
  const profile = createBeastSegmentWeapon(actor, item, act);
  return { ...profile, type: "grenade", system: { ...profile.system, blastZones: act.blastZones ?? [] } };
}

/** Post the ability's required test for its target using the native test pipeline. */
export async function postBeastRequiredTest(item, activity, target, runner) {
  if (!target) return 0;
  const resolve = ids => [...new Set(ids ?? [])].map(id => item.effects.get(id)?.uuid).filter(Boolean);
  const outcomes = normalizeRequiredEffects(activity);
  const always = outcomes.alwaysEffectIds;
  await runner.postRequiredTest({
    title: `${activity.name || item.name}: ${target.name}`,
    testType: activity.testType || "attribute",
    testKey: activity.testKey || "constitution",
    testAttributeOverride: activity.testAttributeOverride || "",
    requiredSuccesses: requiredTestSuccesses({ isOpen: activity.testIsOpen === true, requiredSuccesses: activity.testSuccesses }),
    isOpen: activity.testIsOpen ?? false,
    baseDifficulty: activity.testDifficulty || "average",
    defenderActorUuid: target.uuid,
    whisperToDefender: true,
    onSuccessEffectUuids: resolve([...outcomes.effectIds, ...always]),
    onFailureEffectUuids: resolve([...outcomes.onFailureEffectIds, ...always])
  });
  return 1;
}

/** Apply selected templates through native conversion so source identity and scripts survive. */
export async function applyBeastEffectIds(item, ids, target, flags = {}) {
  if (!target) return;
  for (const id of new Set(ids ?? [])) {
    const effect = item.effects.get(id);
    if (!effect || effect.disabled) continue;
    const data = effect.convertToApplied?.() ?? effect.toObject();
    delete data._id;
    data.disabled = false;
    data.transfer = false;
    data.origin ||= item.uuid;
    data.flags ??= {};
    data.flags.neuroshima = { ...data.flags.neuroshima, ...flags };
    if (typeof target.applyEffect === "function") await target.applyEffect({ effectData: [data] });
    else await ActiveEffect.implementation.create(data, { parent: target });
  }
}

/**
 * Helper class for Neuroshima 1.5 combat-related automation.
 */
export class CombatHelper {
  /** Return the number of wounds a single hit can produce. */
  static woundsPerHit(count) {
    return Number.isInteger(count) && count > 1 && count <= 10
      && game.settings.get("neuroshima", "multipleWoundsPerHit") === true ? count : 1;
  }
  /**
   * Shift a wound type along its regular or bruising track.
   * Custom types stay unchanged and shifts stop at either end of the track.
   */
  static shiftDamageType(type, steps = 1) {
    if (!steps) return type;
    const regular = ["D", "L", "C", "K"];
    const bruising = ["sD", "sL", "sC", "sK"];
    const track = type?.startsWith?.("s") ? bruising : regular;
    const index = track.indexOf(type);
    if (index < 0) return type;
    return track[Math.clamp(index + Number(steps || 0), 0, track.length - 1)];
  }

  /**
   * Apply damage to a single actor with optional opposed test data.
   * @param {Actor} actor The defender actor.
   * @param {Object} attackData The rollData from the attack.
   * @param {Object} options Additional options (isOpposed, spDifference, attackerMessageId).
   */
  static async applyDamageToActor(actor, attackData, options = {}) {
    game.neuroshima.group(`CombatHelper | applyDamageToActor: ${actor.name}`);
    const suppressChat = options.suppressChat === true;
    const withPainResistance = options.withPainResistance !== false;

    if (actor.type === "vehicle") {
        const result = await this.applyDamageToVehicle(actor, attackData, options);
        game.neuroshima.groupEnd();
        return result;
    }

    const location = options.location || attackData.finalLocation || "torso";
    const isMelee = attackData.isMelee;
    const initialDamageType = attackData.damage || "L";
    let piercing = attackData.piercing || 0;
    const damageCategory = attackData.damageCategory ?? "physical";
    const spDifference = options.spDifference ?? attackData.successPoints ?? 0;

    // Resolve attacker for attacker-side triggers (preApplyDamage / applyDamage).
    // Prefer document UUIDs so synthetic token actors and embedded Items remain
    // valid; older cards can still use world-document IDs.
    let attackerActor = null;
    if (attackData.actorUuid) {
      try {
        const document = await fromUuid(attackData.actorUuid);
        attackerActor = document?.documentName === "Token"
          ? document.actor
          : document;
      } catch (error) {
        game.neuroshima?.warn?.("[damage] Unable to resolve source actor UUID", {
          actorUuid: attackData.actorUuid,
          error
        });
      }
    }
    if (!attackerActor && attackData.actorId) {
      attackerActor = game.actors.get(attackData.actorId) ?? null;
    }

    let attackerWeapon = null;
    if (attackData.weaponUuid) {
      try {
        const document = await fromUuid(attackData.weaponUuid);
        if (document?.documentName === "Item") attackerWeapon = document;
      } catch (error) {
        game.neuroshima?.warn?.("[damage] Unable to resolve source item UUID", {
          weaponUuid: attackData.weaponUuid,
          error
        });
      }
    }
    if (!attackerWeapon && attackerActor && attackData.weaponId) {
      attackerWeapon = attackerActor.items.get(attackData.weaponId) ?? null;
    }

    // Pure calculation phase. These synchronous triggers may alter the
    // in-memory outgoing packet, but cannot update Foundry documents.
    if (attackerActor) {
      NeuroshimaScriptRunner.executeEventSync("computeApplyDamageModifiers", {
        actor: attackerActor,
        defenderActor: actor,
        weapon: attackerWeapon,
        location,
        attackData,
        damage: attackData,
        role: "source"
      }, { metadata: { role: "source", item: attackerWeapon, damage: attackData } });
    }

    // preApplyDamage (ATTACKER side) — fires before damage type selection.
    // Scripts can modify attackData.damageMelee1/2/3 (melee) or attackData.damage (ranged/thrown)
    // to influence which damage type will ultimately be selected for this hit.
    // Fires for ALL attack sources with a known attacker.
    if (attackerActor) {
        game.neuroshima?.log("[preApplyDamage] fired on attacker", { attacker: attackerActor.name, location });
        await NeuroshimaScriptRunner.executeEvent("preApplyDamage", {
          actor: attackerActor,
          defenderActor: actor,
          weapon: attackerWeapon,
          location,
          attackData,
          role: "source"
        }, { metadata: { role: "source", item: attackerWeapon, damage: attackData } });
    }
    
    // For melee, select the appropriate damage field (damageMelee1/2/3) based on spDifference
    let damageType = initialDamageType;
    if (isMelee) {
        if (spDifference <= 0 && options.isOpposed) {
            game.neuroshima.log("Melee: spDifference <= 0, no damage.");
            game.neuroshima.groupEnd();
            return;
        }
        
        // Try to read damage fields directly from the weapon or from saved roll data
        const attacker = attackData.actorId ? game.actors.get(attackData.actorId) : null;
        const weapon = attacker && attackData.weaponId ? attacker.items.get(attackData.weaponId) : null;
        
        let damageProfiles = [];
        if (attackData.damageMelee1) {
            // Use data saved in the roll (safest for persistence across sessions)
            damageProfiles = [
                attackData.damageMelee1,
                attackData.damageMelee2 || "L",
                attackData.damageMelee3 || "C"
            ];
            game.neuroshima.log("Melee: Damage profiles from roll data", damageProfiles);
        } else if (weapon && weapon.system.weaponType === "melee") {
            damageProfiles = [
                weapon.system.damageMelee1 || "D",
                weapon.system.damageMelee2 || "L",
                weapon.system.damageMelee3 || "C"
            ];
            game.neuroshima.log("Melee: Damage profiles from weapon directly", damageProfiles);
        } else {
            damageProfiles = initialDamageType.split("/").map(s => s.trim());
        }

        const tier = Math.clamp(spDifference, 1, 3);
        damageType = damageProfiles[tier - 1] || damageProfiles[0] || "L";
        game.neuroshima.log(`Melee: spDifference=${spDifference}, selected damage profile=${damageType} (from ${initialDamageType})`);
    }

    if (attackerActor && options.isOpposed) {
      const opposedDamageArgs = {
        actor: attackerActor,
        defenderActor: actor,
        weapon: attackerWeapon,
        damageType,
        spDifference,
        attackData,
        opposedTest: options.opposedTest ?? attackData.opposedResult ?? null
      };
      await NeuroshimaScriptRunner.executeEvent("calculateOpposedDamage", opposedDamageArgs, {
        metadata: { role: "source", item: attackerWeapon, damage: opposedDamageArgs }
      });
      damageType = opposedDamageArgs.damageType ?? damageType;
    }

    const weaponType = attackData.weaponType ?? attackerWeapon?.system?.weaponType;
    const reduceLimbDamage = !isMelee && !attackData.isGrenade
        && ["ranged", "thrown", "launcher"].includes(weaponType)
        && ["character", "npc"].includes(actor.type)
        && ["leftArm", "rightArm", "leftLeg", "rightLeg"].includes(location)
        && game.settings.get("neuroshima", "reduceRangedLimbDamage") === true;
    const minimumLimbDamage = reduceLimbDamage && game.settings.get("neuroshima", "rangedLimbDamageMinimum") === true;
    const headDamageShift = location === "head" && attackData.headDamageApplied !== true ? 1 : 0;
    damageType = this.shiftDamageType(damageType, headDamageShift);

    // Store the selected pre-mitigation type in the shared attack context.
    // The final applyDamage trigger runs later, after armour calculation.
    attackData.damageType = damageType;

    const sourceInfo = `<p><em>Source: ${attackData.label || "Weapon"} ${options.attackerMessageId ? `(${options.attackerMessageId})` : ""}</em></p>`;
    
    const rawWounds = [];
    const armorWear = [];
    const durabilityBatch = options.armorDurabilityBatch ?? new ArmorDurabilityBatch(actor);
    const wear = async (incoming, reduction) => {
      const covered = actor.items.filter(item => item.type === "armor" && item.system.equipped
        && durabilityBatch.remaining(item, location) !== 0
        && (Number(item.system.armor?.ratings?.[location]) > 0
          || Object.values(getEffectiveArmorResistances(item, { includeDamage: false }))
            .some(protection => Number(protection[location]) > 0)));
      armorWear.push(...await applyArmorDurabilityWear(actor, location, incoming, reduction.reducedDamageType,
        { ...attackData, weaponType: attackData.weaponType ?? attackerWeapon?.system?.weaponType }, covered, durabilityBatch));
    };
    const reducedDetails = [];
    let totalProjectiles = 0;
    let reducedProjectiles = 0;
    const allPendingResourceUpdates = [];
    const allPendingChatRolls = [];

    const _wType = attackData.weaponType ?? null;
    const attackContext = {
      isGrenade:   attackData.isGrenade   ?? (_wType === "grenade"),
      isMelee:     attackData.isMelee     ?? (_wType === "melee"),
      isRanged:    _wType === "ranged",
      isThrown:    _wType === "thrown",
      attackLabel: attackData.label       ?? null,
      weaponType:  _wType
    };

    // preTakeDamage (DEFENDER side): scripts can modify damageType, piercing, or push extra wounds
    // before armor reduction is applied. Runs before damage reduction.
    const preArgs = { actor, location, damageType, piercing, rawWounds, attackData, ...attackContext };
    preArgs.role = "target";
    NeuroshimaScriptRunner.executeEventSync("computeTakeDamageModifiers", preArgs, {
      metadata: { role: "target", item: attackerWeapon, damage: attackData }
    });
    await NeuroshimaScriptRunner.executeEvent("preTakeDamage", preArgs, {
      metadata: { role: "target", item: attackerWeapon, damage: attackData }
    });
    damageType = preArgs.damageType;
    piercing   = preArgs.piercing;

    if (isMelee) {
        totalProjectiles = 1;
        
        // Apply armor reduction
        const reductionData = this.reduceArmorDamageWithDetails(actor, location, damageType, piercing, attackContext, damageCategory, durabilityBatch);
        await wear(damageType, reductionData);
        if (reductionData.pendingResourceUpdates?.length) allPendingResourceUpdates.push(...reductionData.pendingResourceUpdates);
        if (reductionData.pendingChatRolls?.length) allPendingChatRolls.push(...reductionData.pendingChatRolls);
        
        if (reductionData.reducedDamageType) {
            rawWounds.push({
                name: game.i18n.localize(NEUROSHIMA.woundConfiguration[reductionData.reducedDamageType]?.fullLabel || "NEUROSHIMA.Items.Type.Wound"),
                damageType: reductionData.reducedDamageType,
                damageCategory
            });
        } else {
            reducedProjectiles++;
            reductionData.fullName = game.i18n.localize(NEUROSHIMA.woundConfiguration[damageType]?.fullLabel || damageType);
            reducedDetails.push(reductionData);
        }
    } else {
        const hitBulletsData = attackData.hitBulletsData || [{
            damageCount: attackData.damageCount,
            piercing: piercing,
            successPoints: attackData.successPoints || 1
        }];

        for (const bullet of hitBulletsData) {
            const count = bullet.isPellet ? (bullet.successPoints || 1) : 1;
            const woundsPerHit = this.woundsPerHit(bullet.damageCount);
            for (let i = 0; i < count; i++) {
                totalProjectiles++;
                // Ammunition profiles start from their own unshifted damage.
                const bulletDamage = bullet.damage
                    ? this.shiftDamageType(bullet.damage, headDamageShift) : damageType;
                const reductionData = this.reduceArmorDamageWithDetails(actor, location, bulletDamage, bullet.piercing ?? piercing, attackContext, damageCategory, durabilityBatch);
                await wear(bulletDamage, reductionData);
                if (reductionData.pendingResourceUpdates?.length) allPendingResourceUpdates.push(...reductionData.pendingResourceUpdates);
                if (reductionData.pendingChatRolls?.length) allPendingChatRolls.push(...reductionData.pendingChatRolls);
                let woundType = reductionData.reducedDamageType;
                if (reduceLimbDamage) {
                    if (woundType && woundType !== "D" && woundType !== "sD") {
                        woundType = this.shiftDamageType(woundType, -1);
                    } else {
                        const hitWound = NEUROSHIMA.woundConfiguration[reductionData.originalDamage ?? bulletDamage];
                        woundType = minimumLimbDamage && hitWound ? (hitWound.isBruise ? "sD" : "D") : null;
                    }
                }
                if (woundType) {
                    const name = game.i18n.localize(NEUROSHIMA.woundConfiguration[woundType]?.fullLabel || "NEUROSHIMA.Items.Type.Wound");
                    for (let wound = 0; wound < woundsPerHit; wound++) {
                        rawWounds.push({ name, damageType: woundType, damageCategory });
                    }
                } else {
                    reducedProjectiles++;
                    if (reduceLimbDamage && reductionData.reducedDamageType) reductionData.limbDamageNegated = true;
                    reductionData.fullName = game.i18n.localize(NEUROSHIMA.woundConfiguration[bulletDamage]?.fullLabel || bulletDamage);
                    reducedDetails.push(reductionData);
                }
            }
        }
    }

    if (!options.armorDurabilityBatch) await durabilityBatch.commit();

    if (allPendingResourceUpdates.length > 0) {
        const updatesByItemId = new Map();
        for (const upd of allPendingResourceUpdates) {
            if (!upd?.item || !upd?.key) continue;
            if (upd.delta === undefined && upd.setValue === undefined) continue;
            const id = upd.item.id;
            if (!updatesByItemId.has(id)) updatesByItemId.set(id, { item: upd.item, deltas: [] });
            updatesByItemId.get(id).deltas.push({ key: upd.key, delta: upd.delta, setValue: upd.setValue });
        }
        for (const { item, deltas } of updatesByItemId.values()) {
            try {
                const resources = Array.from(item.system?.resources ?? []).map(r => ({ ...r }));
                for (const upd of deltas) {
                    const idx = resources.findIndex(r => r.key === upd.key);
                    if (idx < 0) continue;
                    const res = resources[idx];
                    const min = res.min ?? 0;
                    const max = res.max ?? 0;
                    let newVal;
                    if (upd.setValue !== undefined) {
                        newVal = upd.setValue;
                    } else {
                        newVal = (res.value ?? 0) + (upd.delta ?? 0);
                    }
                    newVal = Math.max(min, newVal);
                    if (max > 0) newVal = Math.min(max, newVal);
                    resources[idx] = { ...res, value: newVal };
                }
                await item.update({ "system.resources": resources });
            } catch (e) {
                console.warn("Neuroshima | pendingResourceUpdate failed:", e);
            }
        }
    }

    if (allPendingChatRolls.length > 0) {
        for (const rollData of allPendingChatRolls) {
            try {
                const die = new Die({ faces: rollData.sides, number: rollData.count });
                die.results = rollData.results.map(v => ({ result: v, active: true }));
                die._evaluated = true;
                const roll = Roll.fromTerms([die]);
                roll._total = rollData.results.reduce((s, v) => s + v, 0);
                roll._evaluated = true;
                const messageData = {
                    flavor: rollData.flavor ?? "",
                    speaker: rollData.speaker ?? ChatMessage.getSpeaker()
                };
                applyMessageMode(messageData, rollData.rollMode ?? "publicroll");
                await roll.toMessage(messageData);
            } catch (e) {
                console.warn("Neuroshima | pendingChatRoll failed:", e);
            }
        }
    }

    if (rawWounds.length > 0 || reducedProjectiles > 0) {
        let results = [];
        let woundIds = [];

        // Final damage boundary: mitigation is complete, document updates have
        // not happened yet. Source-side scripts run before target-side scripts.
        const finalDamageArgs = {
          actor,
          attackerActor,
          weapon: attackerWeapon,
          location,
          damageType,
          attackData,
          wounds: rawWounds,
          reducedProjectiles,
          reducedDetails
        };
        if (attackerActor) {
          await NeuroshimaScriptRunner.executeEvent("applyDamage", {
            ...finalDamageArgs,
            actor: attackerActor,
            defenderActor: actor,
            role: "source"
          }, {
            metadata: { role: "source", item: attackerWeapon, damage: finalDamageArgs }
          });
        }
        finalDamageArgs.role = "target";
        await NeuroshimaScriptRunner.executeEvent("takeDamage", finalDamageArgs, {
          metadata: { role: "target", item: attackerWeapon, damage: finalDamageArgs }
        });
        
        if (rawWounds.length > 0) {
            // takeDamage (DEFENDER side): fires after armor reduction but BEFORE pain resistance.
            // Scripts can still block (forceSkip) or auto-pass
            // pain resistance (forcePassed) on individual wounds in this mutable array.
            const filteredWounds = rawWounds.filter(w => !w.forceSkip);

            const damageResult = await this.applyDamage(actor, {
                wounds: filteredWounds,
                location,
                source: sourceInfo,
                withPainResistance,
                suppressChat: true,
                additionalSystem: { damageCategory }
            });
            results = damageResult.results;
            woundIds = damageResult.woundIds;

            if (woundIds.length) await this._applyDamageTypeEffects(actor, attackData, woundIds);

            if (!suppressChat) {
                ui.notifications.info(game.i18n.format("NEUROSHIMA.Notifications.DamageApplied", { 
                    count: filteredWounds.length, 
                    name: actor.name 
                }));
            }
        }

        if (armorWear.length) {
          if (results.length) results[0].armorWear = armorWear;
          else if (reducedDetails.length) reducedDetails[0].armorWear = armorWear;
        }
        if (suppressChat) {
            game.neuroshima.groupEnd();
            return { results, woundIds, reducedProjectiles, reducedDetails };
        }

        if (withPainResistance || reducedProjectiles > 0) {
          await this.renderPainResistanceReport(actor, results, woundIds, reducedProjectiles, reducedDetails);
        }
    }
    
    game.neuroshima.groupEnd();
    return null;
  }

  /** Apply vehicle damage and resolve each hit with a durability test. */
  static async applyDamageToVehicle(actor, attackData, options = {}) {
    game.neuroshima.group(`CombatHelper | applyDamageToVehicle: ${actor.name}`);

    const rawLocation = options.location || attackData.finalLocation || "front";
    const location = NEUROSHIMA.vehicleArmorKeys.includes(rawLocation) ? rawLocation : "front";
    const unifiedDamage = game.settings.get("neuroshima", "unifiedVehicleDamage") === true;
    const durBase     = actor.getAttributeTotal("durability");
    const sourceLabel = attackData.label || game.i18n.localize("NEUROSHIMA.Items.Fields.None");
    const { attacker: attackerActor, weapon: attackerWeapon } = await this._resolveDamageSource(attackData);

    if (attackerActor) {
      await NeuroshimaScriptRunner.executeEvent("preApplyDamage", {
        actor: attackerActor,
        defenderActor: actor,
        weapon: attackerWeapon,
        location,
        attackData,
        role: "source"
      }, {
        metadata: { role: "source", item: attackerWeapon, damage: attackData }
      });
    }
    await NeuroshimaScriptRunner.executeEvent("preTakeDamage", {
      actor,
      attackerActor,
      weapon: attackerWeapon,
      location,
      attackData,
      role: "target"
    }, {
      metadata: { role: "target", item: attackerWeapon, damage: attackData }
    });

    // Build list of bullets to process (handles burst fire)
    let bullets;
    if (attackData.isMelee) {
      const spDiff = options.spDifference ?? attackData.successPoints ?? 1;
      const profiles = [
        attackData.damageMelee1 || "D",
        attackData.damageMelee2 || "L",
        attackData.damageMelee3 || "C"
      ];
      bullets = [{ damage: profiles[Math.clamp(spDiff, 1, 3) - 1] || profiles[0] }];
    } else {
      const hitBullets = attackData.hitBulletsData;
      if (hitBullets?.length > 0) {
        bullets = hitBullets.flatMap(bullet => {
          const hits = bullet.isPellet ? (bullet.successPoints || 1) : 1;
          const count = hits * this.woundsPerHit(bullet.damageCount);
          return Array.from({ length: count }, () => bullet);
        });
      } else {
        bullets = Array.from({ length: this.woundsPerHit(attackData.damageCount) }, () => ({ damage: attackData.damage || "L" }));
      }
    }

    const results      = [];
    const negatedItems = [];
    const itemsToCreate = [];

    const baseDamageCategory = attackData.damageCategory ?? attackerWeapon?.system?.damageCategory ?? "physical";
    const scale = unifiedDamage ? "unified" : "legacy";
    const damageConfig = VEHICLE_DAMAGE_PROFILES[scale];
    const durabilityResults = normalizeVehicleDurabilityResults(game.settings.get("neuroshima", "vehicleDurabilityResults"))[scale];
    const basePiercing = attackData.piercing || 0;

    for (const bullet of bullets) {
      const charDamageType = bullet.damage || "L";
      const piercing = bullet.piercing ?? basePiercing;
      const damageCategory = bullet.damageCategory ?? baseDamageCategory;

      const effectiveDmgType = unifiedDamage
        ? this._reduceUnifiedVehicleDamage(actor, location, charDamageType, piercing, damageCategory, attackData)
        : this._reduceLegacyVehicleDamage(actor, location, charDamageType, piercing, damageCategory);

      if (!effectiveDmgType) {
        negatedItems.push({ charDamageType });
        continue;
      }

      const outcomes = durabilityResults[effectiveDmgType];

      // Durability test — 3d20, no skill, ≥2 successes
      const durabilityTest = new AttributeTest({
        actor,
        attribute: { key: "durability", value: durBase },
        skill: { key: null, value: 0 },
        preData: {
          label: game.i18n.localize("NEUROSHIMA.Vehicle.DurabilityTest"),
          penalties: {}
        },
        context: {
          isOpen: false,
          applySkillDifficultyShift: false,
          applyDiceDifficultyShift: false,
          eventArgs: { location, damageType: effectiveDmgType }
        }
      });
      await durabilityTest.roll({ sendToChat: false });
      const evalData = durabilityTest.result;
      const diceResults = evalData.rawResults;
      const isPassed = evalData.success;

      const sprawnoscLoss  = isPassed ? outcomes.sprawnoscPassed : outcomes.sprawnoscFailed;
      const agilityPenalty = isPassed ? outcomes.agilityPenaltyPassed : outcomes.agilityPenaltyFailed;
      const locLabel = game.i18n.localize(NEUROSHIMA.vehicleLocations[location]) || location;

      results.push({
        charDamageType,
        effectiveDmgType,
        damageLabel:   game.i18n.localize(damageConfig[effectiveDmgType].label),
        locationLabel: locLabel,
        isPassed,
        sprawnoscLoss,
        agilityPenalty,
        dice:          diceResults.join(", "),
        modifiedResults: evalData.modifiedResults,
        target:        durBase,
        tooltipHtml: durabilityTest.getDataTooltip()
      });

      itemsToCreate.push({
        name:   game.i18n.localize("NEUROSHIMA.Items.Type.Vehicle-damage"),
        type:   "vehicle-damage",
        img:    "systems/neuroshima/assets/img/tire-iron.svg",
        system: { location, damageType: effectiveDmgType, penalty: sprawnoscLoss, agilityPenalty }
      });
    }

    const finalVehicleDamage = { attackData, results, negatedItems, itemsToCreate, location };
    if (attackerActor) {
      await NeuroshimaScriptRunner.executeEvent("applyDamage", {
        actor: attackerActor,
        defenderActor: actor,
        weapon: attackerWeapon,
        role: "source",
        ...finalVehicleDamage
      }, {
        metadata: { role: "source", item: attackerWeapon, damage: finalVehicleDamage }
      });
    }
    await NeuroshimaScriptRunner.executeEvent("takeDamage", {
      actor,
      attackerActor,
      weapon: attackerWeapon,
      role: "target",
      ...finalVehicleDamage
    }, {
      metadata: { role: "target", item: attackerWeapon, damage: finalVehicleDamage }
    });

    // Create all damage items at once
    let woundIds = [];
    if (itemsToCreate.length > 0) {
      const created = await actor.createEmbeddedDocuments("Item", itemsToCreate);
      woundIds = created.map(i => i.id);
      if (woundIds.length) await this._applyDamageTypeEffects(actor, attackData, woundIds);
    }

    const damageResult = { attackData, results, negatedItems, woundIds, location };
    await NeuroshimaChatMessage.renderVehicleDamage(actor, results, negatedItems, woundIds, sourceLabel);

    game.neuroshima.groupEnd();
    return damageResult;
  }

  /** Reduce the character wound scale before mapping to the vehicle item type. */
  static _reduceUnifiedVehicleDamage(actor, location, damageType, piercing, damageCategory, attackData) {
    const vehicleTypes = { D: "VD", L: "VL", C: "VC", K: "VK" };
    const woundType = Object.keys(vehicleTypes).find(type => vehicleTypes[type] === damageType) ?? damageType;
    const context = {
      isMelee: attackData.isMelee,
      isGrenade: attackData.isGrenade,
      isThrown: attackData.weaponType === "thrown",
      isRanged: ["ranged", "launcher"].includes(attackData.weaponType),
      weaponType: attackData.weaponType,
      attackLabel: attackData.label
    };
    const { reducedDamageType } = this.reduceArmorDamageWithDetails(actor, location, woundType, piercing, context, damageCategory);
    return reducedDamageType ? vehicleTypes[reducedDamageType.replace(/^s/, "")] ?? null : null;
  }

  /** Reduce damage on the original three-tier vehicle scale. */
  static _reduceLegacyVehicleDamage(actor, location, charDamageType, piercing, damageCategory) {
    const vMapping = { D: null, sD: null, L: null, sL: null, C: "VL", sC: "VL", K: "VC", sK: "VC" };
    if (actor.system.armor?.[location]?.weakPoint) vMapping.L = vMapping.sL = "VL";
    // Map → vehicle damage type
    const vehicleDmgType = Object.hasOwn(vMapping, charDamageType)
      ? vMapping[charDamageType]
      : "VK";

    if (!vehicleDmgType) return null;

    // Vehicle armor: unified via getArmorRating (built-in plate + equipped items)
    const { uncappedSP: rawSP, weakPoint: vWeakPoint } = this.getArmorRating(actor, location, damageCategory);

    let vehicleDmgTypeFinal = vehicleDmgType;
    if (vWeakPoint) {
      const vTiers = ["VL", "VC", "VK"];
      const vIdx = vTiers.indexOf(vehicleDmgTypeFinal);
      if (vIdx !== -1 && vIdx < vTiers.length - 1) vehicleDmgTypeFinal = vTiers[vIdx + 1];
    }

    const vPreArmorArgs = { actor, location, damageType: vehicleDmgTypeFinal, piercing, damageCategory };
    NeuroshimaScriptRunner.executeEventSync("preAPCalc", vPreArmorArgs, {
      metadata: { role: "target", damage: vPreArmorArgs }
    });
    vehicleDmgTypeFinal = vPreArmorArgs.damageType ?? vehicleDmgTypeFinal;
    const vArmorArgs = { actor, location, damageType: vehicleDmgTypeFinal, sp: rawSP, piercing: vPreArmorArgs.piercing ?? piercing, bonusSP: 0, damageCategory };
    NeuroshimaScriptRunner.executeEventSync("APCalc", vArmorArgs, {
      metadata: { role: "target", damage: vArmorArgs }
    });
    const armorSP = clampArmor(actor, Number(vArmorArgs.sp ?? rawSP) + Number(vArmorArgs.bonusSP ?? 0), damageCategory);

    const vConfig = NEUROSHIMA.vehicleDamageConfiguration;
    const origPoints = vConfig[vehicleDmgTypeFinal]?.damagePoints ?? 1;
    const actualReduction = this.computeActualReduction(armorSP, vArmorArgs.piercing);
    const reducedPoints = Math.max(0, origPoints - actualReduction);
    const vOrder = ["VL", "VC", "VK"];
    const reducedEntry = Object.entries(vConfig).find(([, cfg]) => cfg.damagePoints === reducedPoints);
    let effectiveDmgType = reducedPoints === 0 ? null : (reducedEntry?.[0] ?? null);
    if (!effectiveDmgType && reducedPoints > 0) {
      effectiveDmgType = vOrder[Math.max(0, vOrder.indexOf(vehicleDmgTypeFinal) - actualReduction)] ?? null;
    }
    return effectiveDmgType;
  }

  /**
   * Apply damage from a weapon roll to a set of actors.
   * @param {ChatMessage} message The roll chat message.
   * @param {Array<Actor>} actors Array of actors to apply damage to.
   * @returns {Promise<void>}
   */
  static async applyWeaponDamage(message, actors) {
    let flags = message.getFlag("neuroshima", "test")?.result;
    const opposedResult = message.getFlag("neuroshima", "opposedResult");
    const attackMessageId = message.getFlag("neuroshima", "attackMessageId");

    game.neuroshima.group("CombatHelper | applyDamage");
    
    // If the message is an opposed-result report, fetch roll data from the original attack message
    if (!flags && opposedResult && attackMessageId) {
        const attackMessage = game.messages.get(attackMessageId);
        if (attackMessage) {
            flags = attackMessage.getFlag("neuroshima", "test")?.result;
            if (flags) {
                flags = foundry.utils.mergeObject(foundry.utils.deepClone(flags), {
                    opposedResult: opposedResult
                });
                game.neuroshima.log("Attack data retrieved from linked message:", { attackMessageId });
            }
        }
    }

    // Fire Correction — inject corrected hits into flags before damage calculation
    const fireCorrectionApplied = message.getFlag("neuroshima", "fireCorrectionApplied");
    const correctedHits = fireCorrectionApplied ? (message.getFlag("neuroshima", "correctedHits") ?? 0) : 0;
    const fireCorrectionIsSuccess = message.getFlag("neuroshima", "fireCorrectionIsSuccess") ?? false;

    if (fireCorrectionApplied && correctedHits > 0) {
        flags = foundry.utils.deepClone(flags);
        const firstHit = flags.hitBulletsData?.[0];
        const baseDamage = firstHit?.damage ?? flags.damage ?? "L";
        const basePiercing = firstHit?.piercing ?? 0;
        const baseIsPellet = firstHit?.isPellet ?? false;
        const baseSP = baseIsPellet ? (firstHit?.successPoints ?? 1) : 1;
        const baseBullet = {
            damage: baseDamage,
            damageCount: firstHit?.damageCount ?? flags.damageCount,
            piercing: basePiercing,
            isPellet: baseIsPellet,
            successPoints: baseSP
        };
        const firstMissed = fireCorrectionIsSuccess ? (flags.hitBulletsData?.length ?? 0) : 0;
        const useProjectileProfiles = game.settings.get("neuroshima", "multipleWoundsPerHit") === true;
        const correctionBullets = Array.from({ length: correctedHits }, (_, index) => {
            const projectile = flags.bulletSequence?.[firstMissed + index];
            if (!useProjectileProfiles || projectile?.damageCount == null) return { ...baseBullet };
            const damage = projectile.isPellet
                ? RangedWeaponTest.pelletDamageAtDistance(projectile.pelletRanges, flags.distance)
                : projectile.damage;
            return { ...baseBullet, ...projectile, damage, successPoints: projectile.isPellet ? baseSP : 1 };
        });
        if (!fireCorrectionIsSuccess) {
            flags.hitBulletsData = correctionBullets;
            flags.isSuccess = true;
        } else {
            flags.hitBulletsData = [...(flags.hitBulletsData || []), ...correctionBullets];
        }
        game.neuroshima.log("Fire Correction | Damage with correction", { correctedHits, fireCorrectionIsSuccess, hitBulletsData: flags.hitBulletsData });
    }

    game.neuroshima.log("Input parameters:", { messageId: message.id, flags, actors: actors.map(a => a.name) });

    if (!flags || !flags.isWeapon) {
        game.neuroshima.log("Error: No flags or message is not a weapon roll.");
        game.neuroshima.groupEnd();
        return;
    }

    // Check whether this is a melee attack waiting for a defense roll
    if (flags.isMelee && flags.targets?.length > 0) {
        // No opposed result yet — block damage application
        if (!flags.opposedResult) {
            ui.notifications.warn(game.i18n.localize("NEUROSHIMA.Warnings.MeleeNeedsDefense"));
            game.neuroshima.groupEnd();
            return;
        }

        // Defense won — do not apply damage
        if (flags.opposedResult.winner !== "attacker") {
            ui.notifications.info(game.i18n.localize("NEUROSHIMA.Info.DefenseBlockedDamage"));
            game.neuroshima.groupEnd();
            return;
        }
    }

    // Allow GM to force damage application even on failed tests
    const isSuccess = flags.isSuccess === true;
    const isGM = game.user.isGM;

    if (!isSuccess && !isGM) {
        game.neuroshima.log("Error: Test was not successful and user is not GM.");
        game.neuroshima.groupEnd();
        return;
    }

    let hitBulletsData = flags.hitBulletsData || [];
    
    // If it's a failure but GM is forcing damage, we need bullet data
    if (hitBulletsData.length === 0 && isGM) {
        game.neuroshima.log("Warning: No hit data. Using base data for GM-forced damage.");
        if (flags.bulletSequence && flags.bulletSequence.length > 0) {
            // For GM force, use ALL bullets from sequence, not just first
            hitBulletsData = flags.bulletSequence.map(bullet => ({
                ...bullet,
                successPoints: bullet.successPoints || 1
            }));
            game.neuroshima.log("Forced damage: Using all bullets from sequence", {
              bulletCount: hitBulletsData.length,
              bullets: hitBulletsData.map(b => ({ damage: b.damage, piercing: b.piercing }))
            });
        } else {
            // Fallback for melee or when no sequence exists
            hitBulletsData = [{
                damage: flags.damage || "L",
                damageCount: flags.damageCount,
                piercing: flags.piercing || 0,
                isPellet: flags.isPellet || false,
                successPoints: flags.successPoints || 1
            }];
        }
    }
    // The actor-level pipeline reads hitBulletsData from attackData. Persist
    // the GM fallback/correction packet before dispatching it to each target.
    flags.hitBulletsData = hitBulletsData;

    const isMelee = flags.isMelee;
    
    // Read the location override from message flags (overrides the default from roll data)
    const selectedLocation = message.getFlag("neuroshima", "selectedLocation");
    const location = selectedLocation || flags.finalLocation || "torso";
    
    game.neuroshima.log("Damage logic:", { 
      isMelee, 
      location,
      selectedLocation,
      finalLocationFromFlags: flags.finalLocation,
      hitBulletsData: hitBulletsData.map(b => ({
        damage: b.damage,
        piercing: b.piercing,
        isPellet: b.isPellet,
        successPoints: b.successPoints
      }))
    });

    for (const actor of actors) {
        await this.applyDamageToActor(actor, flags, {
            attackerMessageId: message.id,
            location: location,
            spDifference: flags.opposedResult?.spDifference,
            isOpposed: !!flags.opposedResult
        });
    }
    game.neuroshima.groupEnd();
  }

  static async processPainResistance(actor, rawWounds, location, sourceInfo) {
    const config = game.neuroshima?.config ?? NEUROSHIMA;
    const skillKey = "painResistance";
    const statKey = "charisma";
    const skillValue = Number(actor.system.skills?.[skillKey]?.value ?? 0);
    const statValue = Number(
      actor.system.attributeTotals?.[statKey]
      ?? actor.system.attributes?.[statKey]
      ?? 10
    );
    const results = [];
    const processedWounds = [];

    for (const wound of rawWounds) {
      const woundConfig = config.woundConfiguration?.[wound.damageType] ?? {};
      if (!woundConfig.difficulty) {
        const penalty = Number(woundConfig.penalties?.[0] ?? 160);
        results.push({
          name: wound.name, damageType: wound.damageType, isPassed: false,
          isCritical: true, penalty, location, modifiedResults: [], annotation: wound.annotation || null
        });
        processedWounds.push({
          name: wound.name,
          type: "wound",
          system: {
            location, damageType: wound.damageType,
            damageCategory: wound.damageCategory ?? "physical",
            penalty, description: sourceInfo
          }
        });
        continue;
      }

      const test = wound.painTestData ? await SkillTest.recreate(wound.painTestData) : new SkillTest({
        actor,
        attribute: { key: statKey, value: statValue },
        skill: { key: skillKey, value: skillValue },
        preData: {
          label: game.i18n.localize("NEUROSHIMA.Skills.painResistance"),
          penalties: { base: Number(woundConfig.difficulty.min ?? 0) },
          annotations: [wound.annotation].filter(Boolean)
        },
        context: {
          isOpen: false,
          rollType: "painResistance",
          subtype: wound.damageType,
          applySkillDifficultyShift: game.settings.get("neuroshima", "allowPainResistanceShift"),
          applyDiceDifficultyShift: true,
          eventArgs: { damageType: wound.damageType, location, sourceInfo }
        }
      });
      if (wound.painReroll) test.context.reroll = true;
      if (wound.painTestData) {
        test.restoreBasePreData();
        delete test.preData.fixedDice;
        delete test.preData.fixedRolledDice;
        test.context.reroll = true;
      }
      if (wound.forcePassed === true) {
        test.forceSuccess({ mode: "skipRoll" });
      }
      await test.roll({ sendToChat: false, restoreInput: !wound.painTestData });
      const data = test.result;
      const passed = data.success === true;
      const painPenalties = wound.painPenalties ?? woundConfig.penalties;
      const penalty = Number(painPenalties?.[passed ? 0 : 1] ?? 0);
      // Keep pain-specific context on the test result so the modern tooltip
      // can explain the wound and its consequence in addition to roll maths.
      Object.assign(data, {
        woundName: wound.name,
        damageType: wound.damageType,
        location,
        painPenalty: penalty,
        forcePassed: wound.forcePassed === true
      });
      results.push({
        name: wound.name,
        damageType: wound.damageType,
        baseDifficulty: woundConfig.difficulty.label,
        difficulty: data.difficultyLabel,
        isPassed: passed,
        forcePassed: wound.forcePassed === true,
        penalty,
        dice: data.rawResults,
        modifiedResults: data.modifiedResults,
        successPoints: data.successPoints,
        target: data.target,
        skill: test.skill?.value ?? skillValue,
        isCritical: false,
        isCritSuccess: data.isCritSuccess,
        isCritFailure: data.isCritFailure,
        annotation: wound.annotation || null,
        tooltipHtml: test.getDataTooltip(),
        testData: test.toData(), painPenalties: [...(painPenalties ?? [])]
      });
      processedWounds.push({
        name: wound.name,
        type: "wound",
        system: {
          location, damageType: wound.damageType,
          damageCategory: wound.damageCategory ?? "physical",
          penalty, description: sourceInfo
        }
      });
    }
    return { processedWounds, results };
  }

  static async applyDamage(actor, {
    damageType = "L", wounds, location = "torso", source = "", nameOverride,
    penaltyOverride, additionalSystem = {}, withPainResistance = false,
    withHooks = false, forcePassed = false, annotation = null, suppressChat = false
  } = {}) {
    let rawWounds = wounds ? [...wounds] : [{
      name: nameOverride ?? game.i18n.localize(`NEUROSHIMA.DamageType.${damageType}`),
      damageType, forcePassed, annotation
    }];
    if (withHooks) {
      const args = { actor, wounds: rawWounds, location, role: "target" };
      await NeuroshimaScriptRunner.executeEvent("takeDamage", args, {
        metadata: { role: "target", damage: args }
      });
      rawWounds = rawWounds.filter(wound => !wound.forceSkip);
    }
    if (!rawWounds.length) return { wounds: [], results: [], woundIds: [] };

    let results = [];
    let documents;
    if (withPainResistance && penaltyOverride == null) {
      const pain = await this.processPainResistance(actor, rawWounds, location, source);
      results = pain.results;
      documents = pain.processedWounds;
    } else {
      documents = rawWounds.map(wound => ({
        name: wound.name ?? nameOverride ?? game.i18n.localize(`NEUROSHIMA.DamageType.${wound.damageType}`),
        type: "wound",
        system: {
          location,
          damageType: wound.damageType,
          damageCategory: wound.damageCategory ?? "physical",
          penalty: penaltyOverride ?? NEUROSHIMA.woundConfiguration?.[wound.damageType]?.penalties?.[0] ?? 20,
          description: source
        }
      }));
    }
    documents = documents.map(document => ({
      ...document,
      system: {
        isActive: true, isHealing: false,
        ...document.system, ...additionalSystem
      }
    }));
    const created = await actor.createEmbeddedDocuments("Item", documents);
    const woundIds = created.map(wound => wound.id);
    results = results.map((result, index) => ({ ...result, woundId: woundIds[index] }));
    if (!suppressChat && withPainResistance && results.length) {
      await NeuroshimaChatMessage.renderPainResistance(actor, results, woundIds, 0, []);
    }
    return { wounds: created, results, woundIds, location };
  }

  /**
   * Renders a Pain Resistance test report to chat.
   * Delegates to the NeuroshimaChatMessage API.
   * @param {Actor} actor
   * @param {Array} results - Pain-resistance test results
   * @param {Array<string>} woundIds - Wound IDs
   * @param {number} reducedProjectiles - Number of reduced projectiles/wounds
   * @param {Array} reducedDetails - Detailed reduction data for each reduced projectile
   */
  static async renderPainResistanceReport(actor, results, woundIds, reducedProjectiles = 0, reducedDetails = [], options = {}) {
    return NeuroshimaChatMessage.renderPainResistance(actor, results, woundIds, reducedProjectiles, reducedDetails, options);
  }

  /** Serialize edits and reversal of reports belonging to the same damage application. */
  static _painReportQueues = new Map();

  static _withPainReportLock(message, operation) {
    const key = message.getFlag("neuroshima", "damageSource")?.messageId ?? message.id;
    const previous = this._painReportQueues.get(key) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    const tail = current.catch(() => undefined);
    this._painReportQueues.set(key, tail);
    tail.finally(() => { if (this._painReportQueues.get(key) === tail) this._painReportQueues.delete(key); });
    return current;
  }

  static async _painReportActor(message) {
    const uuid = message.getFlag("neuroshima", "actorUuid");
    const document = uuid ? await fromUuid(uuid) : null;
    return document?.actor ?? document ?? game.actors.get(message.getFlag("neuroshima", "actorId"));
  }

  static async rerollPainResistance(message, indices, requestingUserId = game.user.id) {
    if (message?.getFlag("neuroshima", "messageType") !== "painResistanceReport" || !Array.isArray(indices)) {
      throw new Error("Nieprawidłowy raport odporności na ból.");
    }
    if (!game.user.isGM) {
      const { NeuroshimaSocket } = await import("./foundry-compat.js");
      return NeuroshimaSocket.gmExecute("rerollPainResistance", message.id, indices);
    }
    return this._withPainReportLock(message, async () => {
      const actor = await this._painReportActor(message);
      const user = game.users.get(requestingUserId);
      if (!actor || !user?.active || (!user.isGM && !actor.testUserPermission(user, "OWNER"))) {
        throw new Error("Brak uprawnień do przerzutu tego testu.");
      }
      if (message.getFlag("neuroshima", "isReversed")) throw new Error("Obrażenia zostały już cofnięte.");
      const results = foundry.utils.deepClone(message.getFlag("neuroshima", "results") ?? []);
      const woundIds = message.getFlag("neuroshima", "woundIds") ?? [];
      const updates = [], rollback = [];
      const targets = indices.length ? [...new Set(indices.map(Number))] : results.flatMap((result, index) => {
        const wound = actor.items.get(result.woundId ?? woundIds[index]);
        return !result.isCritical && !result.forcePassed && wound?.type === "wound"
          && !wound.system.isHealing && wound.system.isActive !== false
          && wound.system.damageType === result.damageType && Number(wound.system.penalty) === Number(result.penalty)
          ? [index] : [];
      });
      for (const index of targets) {
        if (!Number.isInteger(index)) throw new Error("Nieprawidłowy wynik testu.");
        const result = results[index];
        const wound = actor.items.get(result?.woundId ?? woundIds[index]);
        if (!result || result.isCritical || result.forcePassed || !wound || wound.type !== "wound"
          || wound.system.isHealing || wound.system.isActive === false
          || wound.system.damageType !== result.damageType || Number(wound.system.penalty) !== Number(result.penalty)) {
          throw new Error("Tej rany nie można teraz przerzucić.");
        }
        const rerolled = await this.processPainResistance(actor, [{
          name: result.name, damageType: result.damageType, damageCategory: wound.system.damageCategory,
          annotation: result.annotation, painTestData: result.testData, painPenalties: result.painPenalties,
          painReroll: true
        }], result.location ?? wound.system.location, wound.system.description);
        results[index] = { ...rerolled.results[0], armorWear: result.armorWear, woundId: wound.id, rerollCount: (result.rerollCount ?? 0) + 1 };
        updates.push({ _id: wound.id, "system.penalty": results[index].penalty });
        rollback.push({ _id: wound.id, "system.penalty": wound.system.penalty });
      }
      if (!updates.length) return;
      await actor.updateEmbeddedDocuments("Item", updates);
      try { await NeuroshimaChatMessage.updatePainResistance(message, actor, results); }
      catch (error) { await actor.updateEmbeddedDocuments("Item", rollback); throw error; }
      return { updated: updates.length };
    });
  }

  static canReverseDamage(message) {
    if (!message || message.getFlag("neuroshima", "messageType") !== "painResistanceReport"
      || message.getFlag("neuroshima", "isReversed") || !this.canPerformCombatAction()) return false;
    return (message.getFlag("neuroshima", "woundIds") ?? []).length > 0
      || collectArmorDurabilityWear(message.getFlag("neuroshima", "results") ?? [],
        message.getFlag("neuroshima", "reducedDetails") ?? []).length > 0;
  }

  static async reverseDamage(message) {
    if (!game.user.isGM) return;
    return this._withPainReportLock(message, async () => {
      if (message.getFlag("neuroshima", "isReversed")) return { reversed: true, alreadyReversed: true };
      const source = message.getFlag("neuroshima", "damageSource");
      const reports = source ? game.messages.contents.filter(report => {
        const link = report.getFlag("neuroshima", "damageSource");
        return link?.messageId === source.messageId && link?.kind === source.kind
          && !report.getFlag("neuroshima", "isReversed");
      }) : [message];
      if (source?.sessionId) {
        const session = await game.neuroshima.melee.get(source.sessionId, { messageId: source.messageId });
        if (session?.operationLedger?.[`${session.id}:damage:${source.kind}`]?.status === "running") {
          throw new Error("Poczekaj na zakończenie zadawania obrażeń.");
        }
      }
      const batch = [];
      for (const report of reports) {
        if (report.getFlag("neuroshima", "isReversed")) continue;
        const actor = await this._painReportActor(report);
        if (!actor) throw new Error(game.i18n.localize("NEUROSHIMA.Notifications.ActorNotFound"));
        batch.push({ report, actor });
      }
      for (const { report, actor } of batch) {
        const ids = report.getFlag("neuroshima", "woundIds") ?? [];
        const wear = collectArmorDurabilityWear(report.getFlag("neuroshima", "results") ?? [],
          report.getFlag("neuroshima", "reducedDetails") ?? []);
        await reverseArmorDurabilityWear(actor, wear);
        const existing = ids.filter(id => actor.items.has(id));
        if (existing.length) await actor.deleteEmbeddedDocuments("Item", existing);
        const effects = actor.effects.filter(effect => {
          const wounds = effect.getFlag("neuroshima", "damageWoundIds") ?? [];
          return wounds.length && wounds.every(id => ids.includes(id));
        });
        if (effects.length) await actor.deleteEmbeddedDocuments("ActiveEffect", effects.map(effect => effect.id));
        await report.update({
          "flags.neuroshima.isReversed": true,
          content: report.content + `<div class="refund-status">${game.i18n.localize("NEUROSHIMA.Notifications.StatusReversed")}</div>`
        });
      }
      if (source) {
        const origin = game.messages.get(source.messageId);
        if (source.sessionId) {
          const session = await game.neuroshima.melee.get(source.sessionId, { messageId: source.messageId });
          if (!session) throw new Error("Nie odnaleziono sesji źródłowej obrażeń.");
          await game.neuroshima.melee.dispatch({
            type: "resetDamage", sessionId: session.id, messageId: source.messageId,
            expectedRevision: session.revision, commandId: foundry.utils.randomID(),
            payload: { reportMessageId: message.id, kind: source.kind }
          });
        } else if (origin) {
          const key = source.kind === "hail" ? "hailResult" : "opposedResult";
          const result = origin.getFlag("neuroshima", key);
          if (result) await origin.setFlag("neuroshima", key, { ...result, applied: false, beastActionsApplied: false });
        }
      }
      ui.notifications.info(game.i18n.localize("NEUROSHIMA.Notifications.StatusReversed"));
      return { reversed: true };
    });
  }

  /**
   * Reverse the rest action, restoring wound penalties and recreating deleted wounds.
   * @param {ChatMessage} message The chat message with rest report.
   */
  static async reverseRest(message) {
    if (!game.user.isGM) return;

    game.neuroshima.group("CombatHelper | reverseRest");
    
    const actorUuid = message.getFlag("neuroshima", "actorUuid");
    const actorId = message.getFlag("neuroshima", "actorId");
    const restorationData = message.getFlag("neuroshima", "restorationData");
    const isReversed = message.getFlag("neuroshima", "isReversed");

    if (isReversed) {
        game.neuroshima.log("Cancelled: Rest has already been reversed.");
        game.neuroshima.groupEnd();
        return;
    }

    if (!restorationData) {
        game.neuroshima.error("Brak danych do wycofania odpoczynku.");
        game.neuroshima.groupEnd();
        return;
    }

    // Resolve actor
    let actor = null;
    if (actorUuid) {
        const doc = await fromUuid(actorUuid);
        actor = doc?.actor || doc;
    }
    if (!actor && actorId) {
        actor = game.actors.get(actorId);
    }

    if (!actor) {
        game.neuroshima.error("Nie znaleziono aktora.", { actorUuid, actorId });
        ui.notifications.error(game.i18n.localize("NEUROSHIMA.Notifications.ActorNotFound"));
        game.neuroshima.groupEnd();
        return;
    }

    // 1. Restore updated wounds
    if (restorationData.updates.length > 0) {
        // Only update wounds that still exist
        const validUpdates = restorationData.updates.filter(u => actor.items.has(u._id));
        if (validUpdates.length > 0) {
            await actor.updateEmbeddedDocuments("Item", validUpdates);
        }
    }

    // 2. Recreate deleted wounds
    if (restorationData.deletions.length > 0) {
        await actor.createEmbeddedDocuments("Item", restorationData.deletions);
    }

    ui.notifications.info(game.i18n.format("NEUROSHIMA.Notifications.RestReversed", { 
        name: actor.name 
    }));

    // Update flag and message UI
    await message.setFlag("neuroshima", "isReversed", true);

    const html = document.createElement("div");
    html.innerHTML = message.content;
    
    const statusDiv = document.createElement("div");
    statusDiv.className = "refund-status";
    statusDiv.style.textAlign = "center";
    statusDiv.style.fontStyle = "italic";
    statusDiv.style.opacity = "0.7";
    statusDiv.style.marginTop = "5px";
    statusDiv.style.borderTop = "1px dashed #777";
    statusDiv.style.paddingTop = "5px";
    statusDiv.textContent = game.i18n.localize("NEUROSHIMA.Notifications.StatusReversed");
    
    html.appendChild(statusDiv);
    await message.update({ content: html.innerHTML });

    game.neuroshima.groupEnd();
  }

  /**
   * Checks whether the current user can see Pain Resistance report details.
   */
  static canShowPainResistanceDetails(actor) {
    const minRole = game.settings.get("neuroshima", "painResistanceMinRole");
    if (game.user.role >= minRole) return true;
    if (actor?.isOwner || game.user.isGM) return true;
    return false;
  }

  /**
   * Checks whether the current user can perform special combat actions (Refund, Reverse).
   */
  static canPerformCombatAction() {
    const minRole = game.settings.get("neuroshima", "combatActionsMinRole");
    return game.user.role >= minRole || game.user.isGM;
  }

  /**
   * Helper to shift hit location based on a numerical value.
   * Useful for pellet spread rules or other mechanics.
   * @param {string} originalLocation The starting location key (e.g., 'torso').
   * @param {number} shift The amount to shift (negative shifts towards lower roll values / head).
   * @returns {string} The new location key.
   */
  static getShiftedLocation(originalLocation, shift) {
    if (shift === 0) return originalLocation;
    if (originalLocation === "inne") return "inne";

    // Body locations in Neuroshima (1-20 roll range order)
    // 1-2: Head, 3-4: Right Arm, 5-6: Left Arm, 7-16: Torso, 17-18: Right Leg, 19-20: Left Leg
    const locationOrder = ["head", "rightArm", "leftArm", "torso", "rightLeg", "leftLeg"];
    
    // Simple implementation based on indices
    let currentIndex = locationOrder.indexOf(originalLocation);
    if (currentIndex === -1) currentIndex = 3; // Torso default

    // Calculate new index
    let newIndex = Math.clamp(currentIndex + shift, 0, locationOrder.length - 1);
    return locationOrder[newIndex];
  }

  /**
   * Shift location based on the actual 1d20 roll value.
   * @param {number} originalRoll 
   * @param {number} shift 
   * @returns {string}
   */
  static getShiftedLocationByRoll(originalRoll, shift) {
    const newRoll = Math.clamp(originalRoll + shift, 1, 20);
    const entry = Object.entries(NEUROSHIMA.bodyLocations).find(([key, data]) => {
        if (!data.roll) return false;
        return newRoll >= data.roll[0] && newRoll <= data.roll[1];
    });
    return entry ? entry[0] : "torso";
  }

  /**
   * Trigger a Pain Resistance roll for an actor.
   * @param {Actor} actor The actor who received damage.
   * @returns {Promise<Roll|null>} The result of the roll.
   */
  static async triggerPainResistance(actor) {
    if (!actor) return null;

    // In Neuroshima 1.5, Pain Resistance is a skill roll based on Willpower (Charyzma)
    // We use our standard dice helper to initiate the test.
    const skillKey = "painResistance";
    const skillValue = actor.system.skills[skillKey]?.value || 0;
    const statKey = "charisma"; // Default for Pain Resistance
    const statValue = actor.system.attributeTotals?.[statKey] || 10;

    // Notify the user
    ui.notifications.info(game.i18n.format("NEUROSHIMA.Notifications.TriggeringPainResistance", { name: actor.name }));

    const test = new SkillTest({
      actor,
      attribute: { key: statKey, value: statValue },
      skill: { key: skillKey, value: skillValue },
      preData: {
        label: game.i18n.localize("NEUROSHIMA.Skills.painResistance")
      },
      context: { isOpen: false, rollType: "painResistance" }
    });
    await test.roll();
    return test;
  }

  /**
   * Compute the actual armor reduction from effective SP (after piercing).
   * Rule: any positive SP remaining = at least 1 reduction;
   *       for SP >= 1: floor + round-up at 0.5 remainder.
   * @param {number} totalArmor - Effective armor SP after all bonuses
   * @param {number} piercing   - Weapon piercing value
   * @returns {number}
   */
  static computeActualReduction(totalArmor, piercing) {
    const r = totalArmor - piercing;
    if (r <= 0) return 0;
    if (r < 1)  return 1;
    return Math.floor(r) + (r % 1 >= 0.5 ? 1 : 0);
  }

  /**
   * Returns total armor SP at a given location for any actor type, plus structured detail entries.
   * Handles: character/npc (items only), creature (naturalArmor + items), vehicle (built-in plate + items).
   * Also applies system.armorBonus.all and system.armorBonus.[location] from Active Effects (physical only).
   *
   * @param {Actor} actor
   * @param {string} location - Body/vehicle location key
   * @param {string} [damageCategory="physical"] - Damage category key
   * @returns {{ totalSP: number, details: Array<{name,ratings,damage,effective}>, weakPoint: boolean }}
   */
  static getArmorRating(actor, location, damageCategory = "physical", durabilityBatch = null) {
    return getArmorRating(actor, location, damageCategory, durabilityBatch);
  }

  /**
   * Reduces damage through armor and returns detailed reduction data for the tooltip.
   * @param {object} [context] - Additional context passed to armorCalculation (e.g. isGrenade, attackLabel)
   * @param {string} [damageCategory="physical"] - Damage category key
   * @private
   */
  static reduceArmorDamageWithDetails(actor, location, damageType, piercing, context = {}, damageCategory = "physical", durabilityBatch = null) {
    const preArmorArgs = {
      actor,
      location,
      damageType,
      piercing,
      damageCategory,
      ...context
    };
    NeuroshimaScriptRunner.executeEventSync("preAPCalc", preArmorArgs, {
      metadata: { role: "target", damage: preArmorArgs }
    });
    location = preArmorArgs.location ?? location;
    damageType = preArmorArgs.damageType ?? damageType;
    piercing = Number(preArmorArgs.piercing ?? piercing);
    damageCategory = preArmorArgs.damageCategory ?? damageCategory;

    const reductionData = {
      originalDamage: damageType,
      piercing: piercing,
      location: location,
      damageCategory,
      armorDetails: [],
      totalArmor: 0,
      reduction: 0,
      reducedDamageType: null
    };

    const { uncappedSP, details, weakPoint } = this.getArmorRating(actor, location, damageCategory, durabilityBatch);
    let totalArmorRating = uncappedSP;
    reductionData.armorDetails = details;

    if (weakPoint) {
      // Słaby punkt eskaluje typ obrażeń o jeden poziom wyżej.
      // Obsługuje zarówno zwykłe rany (D→L→C→K) jak i siniaki (sD→sL→sC→sK).
      const isBruiseWeak = NEUROSHIMA.woundConfiguration[damageType]?.isBruise ?? damageType.startsWith("s");
      const tiersWeak = isBruiseWeak ? ["sD", "sL", "sC", "sK"] : ["D", "L", "C", "K"];
      const currentIdx = tiersWeak.indexOf(damageType);
      if (currentIdx !== -1 && currentIdx < tiersWeak.length - 1) {
        damageType = tiersWeak[currentIdx + 1];
        reductionData.originalDamage = damageType;
      }
    }

    reductionData.totalArmor = totalArmorRating;

    // Run armorCalculation scripts — they may modify SP or add bonusSP
    const armorArgs = {
      actor, location, damageType, sp: totalArmorRating, piercing, bonusSP: 0,
      damageCategory,
      pendingResourceUpdates: [],
      pendingChatRolls: [],
      ...context
    };
    NeuroshimaScriptRunner.executeEventSync("APCalc", armorArgs, {
      metadata: { role: "target", damage: armorArgs }
    });
    totalArmorRating = clampArmor(actor, Number(armorArgs.sp ?? totalArmorRating) + Number(armorArgs.bonusSP ?? 0), damageCategory);
    reductionData.totalArmor = totalArmorRating;

    // Piercing only applies to physical armor
    const effectivePiercing = damageCategory === "physical" ? piercing : 0;

    // Calculate reduction: Armor - Piercing (unified formula)
    const actualReduction = this.computeActualReduction(totalArmorRating, effectivePiercing);
    reductionData.reduction = actualReduction;

    // Resolve pendingResourceUpdates: items with useReduction:true get delta = -actualReduction
    reductionData.pendingResourceUpdates = (armorArgs.pendingResourceUpdates ?? []).map(upd => {
      if (upd.useReduction) {
        return { item: upd.item, key: upd.key, delta: -actualReduction };
      }
      return upd;
    });

    reductionData.pendingChatRolls = armorArgs.pendingChatRolls ?? [];
    
    // Get wound reduction points from config (not HP points!)
    const woundConfig = NEUROSHIMA.woundConfiguration[damageType];
    const baseDamagePoints = woundConfig?.damagePoints || 1;
    const reducedDamagePoints = Math.max(0, baseDamagePoints - actualReduction);

    // Preserve bruise (siniak) nature: sD/sL/sC/sK reduce within their own tier track.
    // A bruised wound reduced by armor stays a bruise — it never becomes a regular wound.
    const isBruise = woundConfig?.isBruise ?? damageType.startsWith("s");
    
    // Map reduced points to damage type
    let reducedDamageType = null;
    
    if (reducedDamagePoints === 0) {
      reducedDamageType = null;
    } else if (reducedDamagePoints >= 4) {
      reducedDamageType = isBruise ? "sK" : "K";
    } else if (reducedDamagePoints === 3) {
      reducedDamageType = isBruise ? "sC" : "C";
    } else if (reducedDamagePoints === 2) {
      reducedDamageType = isBruise ? "sL" : "L";
    } else {
      reducedDamageType = isBruise ? "sD" : "D";
    }

    reductionData.reducedDamageType = reducedDamageType;
    reductionData.baseDamagePoints = baseDamagePoints;
    reductionData.reducedDamagePoints = reducedDamagePoints;

    // Build tooltip for armor reduction
    const locLabel = game.i18n.localize(NEUROSHIMA.bodyLocations[location]?.label || location);
    const origWoundLabel = game.i18n.localize(NEUROSHIMA.woundConfiguration[damageType]?.label || damageType);
    const redWoundLabel = reducedDamageType ? game.i18n.localize(NEUROSHIMA.woundConfiguration[reducedDamageType]?.label || reducedDamageType) : game.i18n.localize("NEUROSHIMA.Chat.None");

    let armorLines = "";
    if (reductionData.armorDetails.length > 0) {
        armorLines = reductionData.armorDetails.map(a => `
            <div class="outcome-item">
                <span class="label">${a.name}:</span>
                <span class="value">${a.effective} (AP ${a.ratings} - ${a.damage})</span>
            </div>
        `).join("");
    } else {
        armorLines = `<div class="outcome-item"><span class="label">${game.i18n.localize("NEUROSHIMA.Armor.NoArmor")}</span></div>`;
    }

    reductionData.tooltip = `
        <div class="neuroshima roll-card tooltip-mode">
            <header class="roll-header tiny">
                ${game.i18n.localize("NEUROSHIMA.Chat.ArmorReduction")} - ${locLabel}
            </header>
            <hr class="dotted-hr tiny">
            <div class="reduction-details tiny" style="padding: 5px; font-size: 0.85em;">
                <div class="detail-row">
                    <strong>${game.i18n.localize("NEUROSHIMA.Chat.OriginalDamage")}:</strong> ${origWoundLabel} (${baseDamagePoints} pkt)
                </div>
                <div class="detail-row">
                    <strong>${game.i18n.localize("NEUROSHIMA.Combat.PiercingAbbr")}:</strong> ${effectivePiercing}
                </div>
                <div class="detail-row">
                    <strong>${game.i18n.localize("NEUROSHIMA.Chat.EffectiveReduction")}:</strong> ${actualReduction} pkt
                </div>
                <hr class="dotted-hr tiny">
                <div class="detail-row">
                    <strong>${game.i18n.localize("NEUROSHIMA.Chat.FinalDamage")}:</strong> ${redWoundLabel} (${reducedDamagePoints} pkt)
                </div>
            </div>
            <hr class="dotted-hr tiny">
            <footer class="roll-outcome tiny">
                <div class="outcome-header" style="font-weight: bold; margin-bottom: 2px;">
                    ${game.i18n.localize("NEUROSHIMA.Items.Type.Armor")} (Total: ${totalArmorRating}):
                </div>
                ${armorLines}
            </footer>
        </div>
    `.trim();

    return reductionData;
  }

  /**
   * Reduces damage based on actor's armor at the hit location.
   * Applies armor reduction logic: Armor Rating - Piercing = Real Reduction
   * If reduction is not complete (e.g., 2.5 armor, 2 piercing = 0.5), the remainder counts as 1 point.
   * 
   * Damage reduction uses wound reduction points (not HP points):
   * - Graze [D]: 1 reduction point
   * - Light Wound [L]: 2 reduction points
   * - Heavy Wound [C]: 3 reduction points
   * - Critical Wound [K]: 4 reduction points
   * 
   * @param {Actor} actor - Target actor
   * @param {string} location - Hit location (torso, head, etc.)
   * @param {string} damageType - Original damage type (D, L, C, K)
   * @param {number} piercing - Piercing value from weapon/ammo
   * @returns {string|null} Reduced damage type or null if completely negated
   */
  static reduceArmorDamage(actor, location, damageType, piercing) {
    game.neuroshima.group("CombatHelper | reduceArmorDamage");
    
    game.neuroshima.log("Kalkulacja efektywnego AP pancerza", {
      actor: actor.name,
      location,
      damageType,
      piercing
    });
    
    // Get effective armor value at hit location (ratings - damage, must be equipped)
    const equipedArmor = actor.items.filter(item => 
      item.type === "armor" && item.system.equipped === true
    );
    
    let totalArmorRating = 0;
    for (const armor of equipedArmor) {
      const effectiveValue = armor.system.effectiveArmor?.[location] || 0;
      const ratings = armor.system.armor?.ratings?.[location] || 0;
      const damage = armor.system.armor?.damage?.[location] || 0;
      
      game.neuroshima.log(`Pancerz: ${armor.name}`, {
        location,
        ratings,
        damage,
        effective: effectiveValue
      });
      
      totalArmorRating += effectiveValue;
    }
    
    game.neuroshima.log("Armor damage reduction", {
      actor: actor.name,
      location,
      damageType,
      piercing,
      totalArmorRating
    });
    
    // Apply the same cap in the legacy reduction entry point.
    totalArmorRating = clampArmor(actor, totalArmorRating);
    // Calculate reduction: Armor - Piercing
    const reduction = totalArmorRating - piercing;
    let actualReduction = 0;
    
    if (reduction >= 1) {
      // Full point reduction
      actualReduction = Math.floor(reduction);
      
      // If there's a half point remainder, count it as 1 additional reduction
      if (reduction % 1 >= 0.5) {
        actualReduction += 1;
      }
    } else if (reduction > 0) {
      // Partial reduction (e.g., 0.5 or 0.25) counts as 1
      actualReduction = 1;
    }
    
    game.neuroshima.log("Armor reduction calculation", {
      rawReduction: reduction,
      actualReduction
    });
    
    // Get wound reduction points from config (not HP points!)
    const woundConfig = NEUROSHIMA.woundConfiguration[damageType];
    const baseDamagePoints = woundConfig?.damagePoints || 1;
    const reducedDamagePoints = Math.max(0, baseDamagePoints - actualReduction);
    
    game.neuroshima.log("Damage point reduction (reduction points)", {
      baseDamagePoints,
      actualReduction,
      reducedDamagePoints
    });
    
    // Map reduced points to damage type
    let reducedDamageType = null;
    
    if (reducedDamagePoints === 0) {
      // No damage after reduction
      game.neuroshima.log("Damage completely negated by armor");
      reducedDamageType = null;
    } else if (reducedDamagePoints >= 4) {
      reducedDamageType = "K";
    } else if (reducedDamagePoints === 3) {
      reducedDamageType = "C";
    } else if (reducedDamagePoints === 2) {
      reducedDamageType = "L";
    } else {
      reducedDamageType = "D";
    }
    
    game.neuroshima.log("Final damage type", {
      originalType: damageType,
      reducedType: reducedDamageType
    });
    
    game.neuroshima.groupEnd();
    return reducedDamageType;
  }

  /**
   * Generuje dane Karty Pacjenta - zestawienie wszystkich ran aktora zgrupowanych po lokacjach
   * @param {Actor} actor - Aktor pacjenta
   * @returns {Object} Dane do szablonu karty pacjenta
   */
  static generatePatientCard(actor) {
    game.neuroshima.group("CombatHelper | generatePatientCard");
    
    // HP may be stored on different paths depending on actor type
    const hpValue = actor.system.hp?.value ?? actor.system.health?.value ?? 0;
    const hpMax = actor.system.hp?.max ?? actor.system.health?.max ?? 27;
    
    game.neuroshima.log("Generowanie karty pacjenta:", { 
      actorName: actor.name,
      hpValue: hpValue,
      hpMax: hpMax,
      systemHp: actor.system.hp,
      systemHealth: actor.system.health
    });

    // Retrieve all wounds from the actor
    const wounds = actor.items.filter(item => item.type === "wound");
    
    game.neuroshima.log("Znalezione rany:", { count: wounds.length, wounds: wounds.map(w => ({ name: w.name, location: w.system.location, type: w.system.damageType, penalty: w.system.penalty })) });

    // Group wounds by location
    const woundsByLocation = {};
    let totalPenalty = 0;

    for (const wound of wounds) {
      const location = wound.system.location || "unknown";
      const damageType = wound.system.damageType || "L";
      const penalty = wound.system.penalty || 0;

      totalPenalty += penalty;

      if (!woundsByLocation[location]) {
        woundsByLocation[location] = [];
      }

      // Look up the full wound type label from the config
      const woundConfig = NEUROSHIMA.woundConfiguration[damageType] || {};
      const fullWoundName = game.i18n.localize(woundConfig.fullLabel || "NEUROSHIMA.Items.Type.Wound");

      // Strip trailing "Rana" (Polish word for "wound") from the display name if present
      // Only strip if there is something remaining after removing it
      let displayName = wound.name;
      if (displayName.endsWith(" Rana")) {
        const stripped = displayName.slice(0, -5).trim();
        if (stripped.length > 0) displayName = stripped;
      } else if (displayName.endsWith("Rana") && displayName.length > 4) {
        const stripped = displayName.slice(0, -4).trim();
        if (stripped.length > 0) displayName = stripped;
      }

      // Estimate healing days: 1 day = 5% reduction
      const estimatedHealingDays = Math.ceil(penalty / 5);
      
      woundsByLocation[location].push({
        id: wound.id,
        uuid: wound.uuid,
        name: displayName,
        damageType: damageType,
        fullWoundName: fullWoundName,
        penalty: penalty,
        isActive: wound.system.isActive ?? true,
        isHealing: wound.system.isHealing || false,
        healingDays: wound.system.healingDays || 0,
        hadFirstAid: wound.system.hadFirstAid || false,
        healingAttempts: wound.system.healingAttempts || 0,
        failedFirstAidAttempts: wound.system.failedFirstAidAttempts || 0,
        failedTreatmentAttempts: wound.system.failedTreatmentAttempts || 0,
        firstAidHealingApplied: wound.system.firstAidHealingApplied || 0,
        originalPenalty: wound.system.originalPenalty ?? null,
        estimatedHealingDays: estimatedHealingDays
      });
    }

    // Konwertuj do tablicy z informacjami o lokacjach (wszystkie lokacje, nawet bez ran)
    const locationsList = Object.entries(NEUROSHIMA.bodyLocations).map(([locationKey, locationData]) => {
      const wounds = woundsByLocation[locationKey] || [];
      const locationLabel = locationData.label || "NEUROSHIMA.Location.Unknown";
      return {
        key: locationKey,
        label: game.i18n.localize(locationLabel),
        wounds: wounds
      };
    }).sort((a, b) => a.label.localeCompare(b.label));

    const patientCardData = {
      actorName: actor.name,
      actorId: actor.id,
      actorImg: actor.img,
      totalHP: hpMax,
      currentHP: hpValue,
      totalPenalty: totalPenalty,
      woundCount: wounds.length,
      locations: locationsList,
      hasWounds: wounds.length > 0,
      config: NEUROSHIMA
    };

    game.neuroshima.log("Karta pacjenta wygenerowana:", { 
      actorName: patientCardData.actorName,
      currentHP: patientCardData.currentHP,
      totalHP: patientCardData.totalHP,
      woundCount: patientCardData.woundCount
    });
    game.neuroshima.groupEnd();

    return patientCardData;
  }

  /** Calculate the remaining penalties for the actor's current wounds. */
  static previewRest(actor, restData) {
    const days = Number(restData.days);
    const regularPenalty = Number(restData.regularPenalty);
    const bruisePenalty = Number(restData.bruisePenalty);
    if (![days, regularPenalty, bruisePenalty].every(value => Number.isSafeInteger(value) && value >= 1)) return null;

    const totals = { regular: { before: 0, after: 0 }, bruise: { before: 0, after: 0 } };
    const wounds = actor.items.filter(i => i.type === "wound").map(wound => {
      const damageType = wound.system.damageType || "D";
      const isBruise = damageType.startsWith("s");
      const dailyRate = isBruise ? bruisePenalty : regularPenalty;
      const old = wound.system.penalty || 0;
      const remaining = Math.max(0, Math.round(old - days * dailyRate));
      const total = isBruise ? totals.bruise : totals.regular;
      total.before += old;
      total.after += remaining;
      const location = game.i18n.localize(NEUROSHIMA.bodyLocations[wound.system.location]?.label ?? "NEUROSHIMA.Location.Torso");
      return { wound, detail: { name: wound.name, img: wound.img, location, damageType, old, new: remaining, removed: remaining === 0 } };
    });
    const healed = wounds.filter(({ detail }) => detail.removed).length;
    return { days, regularPenalty, bruisePenalty, wounds, totals, healed };
  }

  /**
   * Perform rest for an actor, reducing wound penalties.
   * @param {Actor} actor The actor resting.
   * @param {Object} restData Data from the RestDialog (days, regularPenalty, bruisePenalty).
   * @returns {Promise<void>}
   */
  static async rest(actor, restData) {
    const preview = this.previewRest(actor, restData);
    if (!preview) {
        game.neuroshima.error("CombatHelper | rest | Invalid rest data:", restData);
        return;
    }

    const { days, regularPenalty, bruisePenalty, wounds } = preview;
    if (wounds.length === 0) return;

    game.neuroshima.group("CombatHelper | rest");
    game.neuroshima.log("Odpoczynek dla aktora:", { 
      name: actor.name, 
      days, 
      regularPenalty, 
      bruisePenalty 
    });

    const updates = [];
    const idsToDelete = [];
    const healingDetails = [];
    const restorationData = {
        updates: [],
        deletions: []
    };

    for (const { wound, detail } of wounds) {
        if (detail.removed) {
            idsToDelete.push(wound.id);
            healingDetails.push(detail);
            // Store full item data to recreate it later if reversed
            restorationData.deletions.push(wound.toObject());
        } else if (detail.new !== detail.old) {
            updates.push({
                _id: wound.id,
                "system.penalty": detail.new
            });
            healingDetails.push(detail);
            // Store old penalty to restore it later if reversed
            restorationData.updates.push({
                _id: wound.id,
                "system.penalty": detail.old
            });
        }
    }

    // Perform deletions first for wounds that reach 0%
    if (idsToDelete.length > 0) {
        await actor.deleteEmbeddedDocuments("Item", idsToDelete);
    }

    // Perform updates for remaining wounds
    if (updates.length > 0) {
        await actor.updateEmbeddedDocuments("Item", updates);
    }

    if (healingDetails.length > 0) {
        // Send whisper to player and GM
        const content = await foundry.applications.handlebars.renderTemplate("systems/neuroshima/templates/chat/rest-report.hbs", {
            actor: actor.name,
            days,
            count: healingDetails.length,
            details: healingDetails
        });

        await ChatMessage.create({
            user: game.user.id,
            speaker: ChatMessage.getSpeaker({ actor }),
            content: content,
            whisper: [game.user.id, ...game.users.filter(u => u.isGM).map(u => u.id)],
            style: CONST.CHAT_MESSAGE_STYLES.OTHER,
            flags: {
                neuroshima: {
                    messageType: "rest",
                    actorUuid: actor.uuid,
                    actorId: actor.id,
                    restorationData: restorationData,
                    isReversed: false
                }
            }
        });
    }

    game.neuroshima.groupEnd();
  }

  // ── Effect Application helpers ────────────────────────────────────────────

  /**
   * Collect effects with transferType "damage" + documentType "actor" from the
   * attacking actor and/or weapon, then apply them to the defending actor.
   * Called automatically after wounds are created in applyDamageToActor.
   *
   * @param {Actor}  defender   - The actor receiving the damage.
   * @param {Object} attackData - The attack data object (actorId, weaponId, …).
   * @returns {Promise<void>}
   */
  static async _applyDamageTypeEffects(defender, attackData, woundIds = []) {
    const { attacker, weapon } = await this._resolveDamageSource(attackData);
    if (isBeastAbility(weapon) && weapon.system?.testRequired) {
      await postBeastRequiredTest(weapon, beastActivities(weapon)[0], defender, NeuroshimaScriptRunner);
    }
    if (isBeastSegment(weapon) && !weapon.system?.testRequired && weapon.system?.applyEffectsAutomatically !== false) {
      await applyBeastEffectIds(weapon, weapon.system?.alwaysEffectIds, defender, { damageWoundIds: [...woundIds] });
    }
    const sources = new Set(Array.from(attacker?.effects ?? []));
    for (const item of attacker?.items ?? []) {
      if (isBeastAbility(item) && (item.uuid !== weapon?.uuid || item.system?.applyEffectsAutomatically === false || item.system?.testRequired)) continue;
      for (const effect of item.effects ?? []) {
        if (effect.getFlag?.("neuroshima", "equipTransfer") && item.system?.equipped === false) continue;
        const documentType = effect.getFlag?.("neuroshima", "documentType") ?? "actor";
        if (documentType === "actor" || item.uuid === weapon?.uuid) sources.add(effect);
      }
    }
    if (!isBeastAbility(weapon) || (weapon.system?.applyEffectsAutomatically !== false && !weapon.system?.testRequired)) {
      for (const effect of weapon?.effects ?? []) sources.add(effect);
    }
    const toApply = [];
    const seen = new Set();
    for (const effect of sources) {
      if (isBeastSegment(weapon) && !weapon.system?.testRequired && weapon.system?.alwaysEffectIds?.includes(effect.id)
        && effect.parent?.uuid === weapon.uuid) continue;
      if (effect.disabled || effect.getFlag?.("neuroshima", "transferType") !== "damage") continue;
      const key = effect.uuid ?? effect;
      if (seen.has(key)) continue;
      seen.add(key);
      if (effect.getFlag?.("neuroshima", "preApplyScript") || effect.getFlag?.("neuroshima", "filterScript")) {
        const { NeuroshimaAuraManager } = await import("../apps/aura-manager.js");
        if (!await NeuroshimaAuraManager._runPreApplyScript(effect, attacker, defender)) continue;
        if (await NeuroshimaAuraManager._runFilterScript(effect, defender, attacker)) continue;
      }
      const data = effect.convertToApplied();
      foundry.utils.setProperty(data, "flags.neuroshima.damageWoundIds", [...woundIds]);
      toApply.push(data);
    }
    if (toApply.length) await defender.applyEffect({ effectData: toApply });
  }

  /** Resolve the actual attack source, including unlinked token actors and beast actions. */
  static async _resolveDamageSource(attackData) {
    let attacker = null;
    if (attackData.actorUuid) {
      try {
        const document = await fromUuid(attackData.actorUuid);
        attacker = document?.actor ?? document;
      } catch (error) { game.neuroshima?.warn?.("[damage] Invalid source actor UUID", error); }
    }
    attacker ??= attackData.actorId ? game.actors.get(attackData.actorId) : null;
    let weapon = null;
    if (attackData.weaponUuid) {
      try { weapon = await fromUuid(attackData.weaponUuid); }
      catch (error) { game.neuroshima?.warn?.("[damage] Invalid source item UUID", error); }
    }
    weapon ??= attackData.weaponId ? attacker?.items?.get(attackData.weaponId) : null;
    attacker ??= weapon?.actor ?? null;
    return { attacker, weapon };
  }

  /**
   * Apply all "Target" type effects (transferType "target", documentType "actor")
   * from a source document (actor or item) to the given target actors/tokens.
   *
   * Intended to be called from manual scripts or item-use hooks.
   *
   * @param {Actor|Item}        source   - The actor or item whose Target effects are transferred.
   * @param {Array<Actor|Token>} targets - Target actors or tokens.
   * @returns {Promise<void>}
   */
  static async applyTargetEffects(source, targets) {
    const effects = (source.effects?.contents ?? [])
      .filter(e => !e.disabled)
      .filter(e => {
        const tType = e.getFlag?.("neuroshima", "transferType") ?? "owningDocument";
        const dType = e.getFlag?.("neuroshima", "documentType") ?? "actor";
        return tType === "target" && dType === "actor";
      });

    if (!effects.length) return;

    for (const target of targets) {
      const actor = target.actor ?? target;
      const effectData = effects.map(e => e.convertToApplied());
      game.neuroshima.log(`CombatHelper | Applying ${effectData.length} target-type effect(s) to ${actor.name}`);
      await actor.applyEffect({ effectData });
    }
  }

}
