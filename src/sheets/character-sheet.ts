import { clearTempHpDialog, correctSurvivalDialog, deathSaveDialog } from "../runtime/death-saves";
import { tempHpDialog } from "../runtime/health-dialog";
import { damageRollDialog } from "../runtime/damage-roll";
import { longRestDialog, shortRestDialog } from "../runtime/rest-dialogs";
import { waitForDiceSoNiceAnimation } from "../runtime/dice-so-nice";
import { abilities, canonicalSkills, featureCategories, hitDice, SYSTEM_ID } from "../config";
import type { FoundryRuntime, TypeDataModelConstructor } from "../foundry-runtime";
import { resolveActiveCombat, selectInitiativeCombatant } from "../rules/combat";
import { craftingAbility } from "../rules/part7-skills";
import { primaryAbilityWarnings } from "../rules/primary-abilities";
import { applyChatMessageMode, presentRenderedDialog } from "../runtime/ui";
import { readEffectiveSurvival } from "../rules/survival";
import {
  type AbilityKey,
  calculateAttackSummary,
  calculateCharacterDerived,
  type PassivePerceptionMode,
  type SkillSourceMap,
  type WeaponProficiencyMap,
} from "../rules/character-derived";
import { weaponCategories, type WeaponCategoryId } from "../rules/item-choices";
import {
  abilityScoreSources,
  aggregateCharacterEffects,
  collectEmbeddedItemEffects,
} from "../rules/effects";
import {
  applyAttackCrit,
  d20PoolFormula,
  dicePoolForRollMode,
  parseRollMode,
  ROLL_MODES,
  type DicePoolResolution,
  type RollMode,
  selectKeptD20,
} from "../rules/d20-roll";
import {
  recoverBoundedResource,
  recoverPoolOnLongRest,
  spendBoundedResource,
} from "../rules/resources";

const SYSTEM_TEMPLATES_BASE = `systems/${SYSTEM_ID}/templates/actors/character`;

type RecordValue = Record<string, unknown>;

export interface ItemLike {
  id?: string;
  _id?: string;
  name: string;
  type: string;
  system: RecordValue;
  sheet?: { render?: (force?: boolean) => unknown };
}

export interface ActorLike {
  isOwner?: boolean;
  uuid?: string;
  id?: string;
  _id?: string;
  name: string;
  type: string;
  system: RecordValue;
  items?: Iterable<ItemLike> | { contents: ItemLike[] };
  update?: (data: Record<string, unknown>) => Promise<unknown>;
  createEmbeddedDocuments?: (
    type: "Item",
    data: Array<Record<string, unknown>>,
  ) => Promise<unknown>;
  deleteEmbeddedDocuments?: (type: "Item", ids: string[]) => Promise<unknown>;
}

export const POOL_VALUE_PATH = "resources.pool.value";

export const ROLL_MODE_LABEL_KEYS: Record<RollMode, string> = {
  normal: "PIVOT.RollMode.Normal",
  advantage: "PIVOT.RollMode.Advantage",
  disadvantage: "PIVOT.RollMode.Disadvantage",
};

export type D20RollKind = "ability" | "save" | "skill" | "initiative" | "weaponAttack";
export type FormulaRollKind = "weaponDamage" | "magicAbility";

export type SheetRollRequest =
  | {
      kind: "d20";
      rollKind: D20RollKind;
      label: string;
      modifier: number;
      applyAttackCrit: boolean;
    }
  | {
      kind: "formula";
      rollKind: FormulaRollKind;
      label: string;
      formula: string;
    };

export interface CombatantLike {
  id?: string;
  actorId?: string | null;
  update?: (data: Record<string, unknown>) => Promise<unknown>;
}

export interface CombatLike {
  id?: string;
  active?: boolean;
  isActive?: boolean;
  combatants?: Iterable<CombatantLike> | { contents: CombatantLike[] };
}

export interface CharacterSheetContext {
  actor: ActorLike;
  survivalLabel: string;
  survivalStatus: string;
  hpPercent: number;
  poolPercent: number;
  deathSaveSuccessPips: boolean[];
  deathSaveFailurePips: boolean[];
  deathSaveSuccesses: number;
  deathSaveFailures: number;
  isGM: boolean;
  system: RecordValue;
  speciesLabel: string;
  backgroundLabel: string;
  tierLabel: string;
  conMod: string;
  primaryWarnings: string[];
  proficiencyText: {
    weapons: string;
    armour: string;
    shields: string;
  };
  weaponTrainingRows: Array<{
    id: WeaponCategoryId;
    label: string;
    path: string;
    proficient: boolean;
    disabledAttr: "" | "disabled";
  }>;
  magicStreamsText: string;
  scoreSourceText: string;
  form: {
    languagesText: string;
    instrumentsText: string;
    academiaText: string;
    craftingText: string;
  };
  disabledAttr: "" | "disabled";
  editable: boolean;
  config: {
    abilities: typeof abilities;
    magicAbilities: typeof abilities;
    skills: typeof canonicalSkills;
    hitDice: typeof hitDice;
    hitDiceChoices: Record<string, string>;
    featureCategories: typeof featureCategories;
  };
  derived: ReturnType<typeof calculateCharacterDerived>;
  initiativeText: string;
  abilityRows: Array<{
    key: AbilityKey;
    label: string;
    short: string;
    scorePath: string;
    primaryPath: string;
    score: number;
    primary: boolean;
    mod: string;
    save: string;
    abilityClass: string;
    disabledAttr: "" | "disabled";
  }>;
  skillRows: Array<{
    id: string;
    label: string;
    ability: string;
    abilityPath: string;
    proficientPath: string;
    deepeningPath: string;
    expertisePath: string;
    bonusPath: string;
    proficient: boolean;
    deepening: number;
    expertise: boolean;
    bonus: number;
    total: string;
    disabledAttr: "" | "disabled";
  }>;
  items: {
    weapons: Array<
      ItemLike & {
        summary: ReturnType<typeof calculateAttackSummary>;
        disabledAttr: "" | "disabled";
      }
    >;
    armour: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    equipment: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    features: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    feats: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    flaws: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    traits: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    bodyModifications: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    magicStreams: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
    magicAbilities: Array<ItemLike & { disabledAttr: "" | "disabled" }>;
  };
}

export function createPivotCharacterSheetClass(foundry: FoundryRuntime): TypeDataModelConstructor {
  const BaseSheet = foundry.applications.api.HandlebarsApplicationMixin(
    foundry.applications.sheets.ActorSheetV2,
  );

  class PivotCharacterSheet extends BaseSheet {
    editorOpen: boolean | undefined;

    static DEFAULT_OPTIONS = {
      classes: ["pivot-fantasy", "pf-sheet", SYSTEM_ID, "sheet", "actor", "character"],
      position: { width: 820, height: 760 },
      tag: "form",
      window: {
        title: "PIVOT.Sheets.Character.Title",
      },
      form: {
        closeOnSubmit: false,
        submitOnChange: true,
        handler: submitDocumentForm,
      },
      actions: {
        roll: rollAction,
        toggleEditMode: function (this: {
          editorOpen?: boolean;
          render: (force?: boolean) => void;
        }) {
          this.editorOpen = this.editorOpen === false;
          this.render();
        },
        survivalRoll: async function (this: { document: ActorLike }) {
          await damageRollDialog(this.document);
        },
        tempHp: async function (this: { document: ActorLike }) {
          await tempHpDialog(this.document);
        },
        deathSave: async function (this: { document: ActorLike }) {
          await deathSaveDialog(this.document);
        },
        correctSurvival: async function (this: { document: ActorLike }) {
          await correctSurvivalDialog(this.document);
        },
        clearTempHp: async function (this: { document: ActorLike }) {
          await clearTempHpDialog(this.document);
        },
        shortRest: async function (this: { document: ActorLike }) {
          await shortRestDialog(this.document);
        },
        longRest: async function (this: { document: ActorLike }) {
          await longRestDialog(this.document);
        },
        adjustResource: adjustResourceAction,
        recoverPoolLongRest: recoverPoolLongRestAction,
        createItem: createItemAction,
        openItem: openItemAction,
        deleteItem: deleteItemAction,
      },
    };

    static PARTS = {
      header: {
        template: `${SYSTEM_TEMPLATES_BASE}/header.hbs`,
      },
      vitals: {
        template: `${SYSTEM_TEMPLATES_BASE}/vitals.hbs`,
      },
      sheet: {
        template: `${SYSTEM_TEMPLATES_BASE}/sheet.hbs`,
      },
    };

    async _prepareContext(options: Record<string, unknown>): Promise<Record<string, unknown>> {
      const parentContext = await callOptionalSuper(this, "_prepareContext", options);
      const actor = getSheetDocument(this);
      const showEditor = sheetShowsEditor(parentContext.editable !== false, this.editorOpen);
      return {
        ...parentContext,
        ...prepareCharacterSheetContext(actor, showEditor),
      };
    }
  }

  return PivotCharacterSheet;
}

const ABILITY_PRINT_CODE: Record<AbilityKey, string> = {
  str: "Str",
  dex: "Dex",
  con: "Con",
  int: "Int",
  wis: "Wis",
  cha: "Cha",
};

function abilityPrintCode(key: string): string {
  return ABILITY_PRINT_CODE[key as AbilityKey] ?? key;
}

function formatScoreSources(
  itemList: ItemLike[],
  abilitySources: Record<AbilityKey, { score: number }>,
): string {
  const grouped = new Map<AbilityKey, string[]>();
  for (const source of abilityScoreSources(itemList)) {
    const notes = grouped.get(source.ability) ?? [];
    const sign = source.amount >= 0 ? `+${source.amount}` : String(source.amount);
    notes.push(`${source.name} ${sign}`);
    grouped.set(source.ability, notes);
  }
  const parts = abilities.flatMap(({ key }) => {
    const sources = grouped.get(key);
    if (!sources?.length) return [];
    return [`${abilityPrintCode(key)}: base ${abilitySources[key].score}, ${sources.join(", ")}`];
  });
  return parts.length > 0 ? `Score sources. ${parts.join("; ")}.` : "";
}

export function sheetShowsEditor(ownerCanEdit: boolean, editorOpen: boolean | undefined): boolean {
  return ownerCanEdit && editorOpen !== false;
}

export function prepareCharacterSheetContext(
  actor: ActorLike,
  editable = true,
): CharacterSheetContext {
  const system = actor.system ?? {};
  const itemList = getActorItems(actor);
  const armour = itemList.filter((item) => item.type === "armour");
  const equipment = itemList.filter((item) =>
    ["equipment", "weapon", "armour"].includes(item.type),
  );
  const weapons = itemList.filter((item) => item.type === "weapon");
  const features = itemList.filter((item) => item.type === "feature");
  const magicStreams = itemList.filter((item) => item.type === "magicStream");
  const magicAbilities = itemList.filter((item) => item.type === "magicAbility");
  const disabledAttr = editable ? "" : "disabled";

  const abilitySources = Object.fromEntries(
    abilities.map(({ key }) => {
      const source = objectAt(system, ["abilities", key]);
      return [
        key,
        {
          score: numberAt(source, ["score"], 10),
          primary: booleanAt(source, ["primary"], false),
        },
      ];
    }),
  ) as Record<AbilityKey, { score: number; primary: boolean }>;

  const skillSources = Object.fromEntries(
    canonicalSkills.map((skill) => {
      const source = objectAt(system, ["skills", skill.id]);
      const defaultAbility = skill.ability === "varies" ? magicAbility(system) : skill.ability;
      return [
        skill.id,
        {
          ability: abilityAt(source, ["ability"], defaultAbility),
          proficient: booleanAt(source, ["proficient"], false),
          deepening: numberAt(source, ["deepening"], 0),
          expertise: booleanAt(source, ["expertise"], false),
          bonus: numberAt(source, ["bonus"], 0),
        },
      ];
    }),
  ) as SkillSourceMap;
  if (skillSources.controlMagic) {
    skillSources.controlMagic.ability = magicAbility(system);
  }
  const specializationSkills = readSpecializationSkills(system);
  for (const entry of specializationSkills) {
    skillSources[entry.id] = {
      ability: entry.ability,
      proficient: entry.proficient,
      deepening: entry.deepening,
      expertise: entry.expertise,
      bonus: entry.bonus,
    };
  }

  const effectSummary = aggregateCharacterEffects(collectEmbeddedItemEffects(itemList));
  const derived = calculateCharacterDerived(
    {
      level: numberAt(system, ["progression", "level"], 1),
      abilities: abilitySources,
      skills: skillSources,
      magic: {
        awakened: booleanAt(system, ["magic", "awakened"], false),
        ability: nullableAbilityAt(system, ["magic", "ability"]),
      },
      equipment: equipment.map((item) => ({
        weight: numberAt(item.system, ["weight"], 0),
        quantity: numberAt(item.system, ["quantity"], 1),
        carried: booleanAt(item.system, ["carried"], true),
      })),
      armour: armour.map((item) => ({
        name: item.name,
        category: stringAt(item.system, ["category"], ""),
        acBonus: numberAt(item.system, ["acBonus"], 0),
        equipped: booleanAt(item.system, ["equipped"], false),
        ...(stringAt(item.system, ["acStackKey"], "")
          ? { stackKey: stringAt(item.system, ["acStackKey"], "") }
          : {}),
        ...(stringAt(item.system, ["naturalMode"], "") === "higher"
          ? { naturalMode: "higher" as const }
          : {}),
        ...(stringAt(item.system, ["bodyLimit"], "") === "light"
          ? { bodyLimit: "light" as const }
          : {}),
      })),
      manualArmourBonus: numberAt(system, ["attributes", "ac", "bonus"], 0),
      initiativeBonus: numberAt(system, ["attributes", "initiative", "bonus"], 0),
      passivePerceptionMode: passiveModeAt(system, ["attributes", "passivePerception", "mode"]),
      poolBonus: numberAt(system, ["resources", "pool", "maxBonus"], 0),
      mpBonus: numberAt(system, ["magic", "mp", "maxBonus"], 0),
      species: stringAt(system, ["identity", "speciesText"], ""),
      speed: {
        value: numberAt(system, ["attributes", "speed", "value"], 10),
        bonus: numberAt(system, ["attributes", "speed", "bonus"], 0),
      },
      proficiencies: {
        armour: {
          light: booleanAt(system, ["proficiencies", "armour", "light"], false),
          medium: booleanAt(system, ["proficiencies", "armour", "medium"], false),
          heavy: booleanAt(system, ["proficiencies", "armour", "heavy"], false),
        },
        shields: booleanAt(system, ["proficiencies", "shields"], false),
        weapons: objectAt(system, ["proficiencies", "weapons"]) as WeaponProficiencyMap,
      },
    },
    effectSummary,
  );

  const abilityMods = Object.fromEntries(
    abilities.map(({ key }) => [key, derived.abilities[key].mod]),
  ) as Record<AbilityKey, number>;
  const survival = readEffectiveSurvival(actor.system);

  // Helper to format signed numbers
  const formatSigned = (value: number): string => (value >= 0 ? `+${value}` : String(value));

  // Extract species and background labels (from feature items or text fields)
  const speciesCategoryItems = features.filter(
    (item) => stringAt(item.system, ["category"], "") === "species",
  );
  const backgroundCategoryItems = features.filter(
    (item) => stringAt(item.system, ["category"], "") === "background",
  );
  const speciesLabel =
    speciesCategoryItems[0]?.name || stringAt(system, ["identity", "speciesText"], "");
  const backgroundLabel =
    backgroundCategoryItems[0]?.name || stringAt(system, ["identity", "backgroundText"], "");
  // Read tier defensively (ticket 4 will add this field)
  const tierNum = numberAt(system, ["identity", "backgroundTier"], 0);
  const tierLabel = tierNum > 0 ? `Tier ${tierNum}` : "";

  // Calculate Con modifier for HP footnote
  const conMod = formatSigned(derived.abilities.con.mod);

  const weaponProfs = derived.proficiencies.weapons;
  const weaponProfList = weaponCategories
    .filter((entry) => weaponProfs[entry.id])
    .map((entry) => entry.label);
  const weaponTrainingRows = weaponCategories.map((entry) => ({
    id: entry.id,
    label: entry.label,
    path: `system.proficiencies.weapons.${entry.id}`,
    proficient: booleanAt(system, ["proficiencies", "weapons", entry.id], false),
    disabledAttr: disabledAttr as "" | "disabled",
  }));

  const armourProfs = derived.proficiencies.armour;
  const armourProfList: string[] = [];
  if (armourProfs.light) armourProfList.push("Light");
  if (armourProfs.medium) armourProfList.push("Medium");
  if (armourProfs.heavy) armourProfList.push("Heavy");

  const shieldProf = derived.proficiencies.shields ? "Yes" : "None";

  // Split features by category
  const feats = features.filter((item) => stringAt(item.system, ["category"], "") === "feat");
  const flaws = features.filter((item) => stringAt(item.system, ["category"], "") === "flaw");
  const bodyModifications = features.filter(
    (item) => stringAt(item.system, ["category"], "") === "bodyModification",
  );
  const traits = features.filter((item) =>
    ["species", "background", "other"].includes(stringAt(item.system, ["category"], "")),
  );

  // Magic streams text
  const magicStreamsText = magicStreams.map((item) => item.name).join(", ");
  const primaryWarnings = primaryAbilityWarnings({
    primaries: abilities.flatMap(({ key }) => (abilitySources[key].primary ? [key] : [])),
    magicAbility: nullableAbilityAt(system, ["magic", "ability"]),
    level: numberAt(system, ["progression", "level"], 1),
    hasAdaptOrDie: itemList.some(
      (item) =>
        item.type === "feature" &&
        stringAt(item.system, ["category"], "") === "feat" &&
        item.name.trim().toLowerCase() === "adapt or die",
    ),
  });

  return {
    actor,
    survivalLabel: `PIVOT.Survival.${survival.status}`,
    survivalStatus: survival.status,
    hpPercent: fillPercent(survival.hp, survival.max),
    poolPercent: fillPercent(numberAt(system, ["resources", "pool", "value"], 0), derived.pool.max),
    deathSaveSuccessPips: deathSavePips(survival.successes),
    deathSaveFailurePips: deathSavePips(survival.failures),
    deathSaveSuccesses: survival.successes,
    deathSaveFailures: survival.failures,
    isGM:
      (globalThis as typeof globalThis & { game?: { user?: { isGM?: boolean } } }).game?.user
        ?.isGM === true,
    system,
    speciesLabel,
    backgroundLabel,
    tierLabel,
    conMod,
    primaryWarnings,
    proficiencyText: {
      weapons: weaponProfList.join(", ") || "None",
      armour: armourProfList.join(", ") || "None",
      shields: shieldProf,
    },
    weaponTrainingRows,
    magicStreamsText,
    scoreSourceText: formatScoreSources(itemList, abilitySources),
    form: {
      languagesText: stringArrayAt(system, ["identity", "languages"]).join(", "),
      instrumentsText: stringArrayAt(system, ["proficiencies", "instruments"]).join(", "),
      academiaText: specializationNamesAt(system, ["skillSpecializations", "academia"]).join(", "),
      craftingText: specializationNamesAt(system, ["skillSpecializations", "crafting"]).join(", "),
    },
    disabledAttr,
    editable,
    config: {
      abilities,
      magicAbilities: abilities.filter(({ key }) => ["int", "wis", "cha"].includes(key)),
      skills: canonicalSkills,
      hitDice,
      hitDiceChoices: Object.fromEntries(hitDice.map((die) => [die, die])),
      featureCategories,
    },
    derived,
    initiativeText: formatSigned(derived.initiative),
    abilityRows: abilities.map(({ key, label, short }) => ({
      key,
      label,
      short,
      scorePath: `system.abilities.${key}.score`,
      primaryPath: `system.abilities.${key}.primary`,
      score: abilitySources[key].score,
      primary: abilitySources[key].primary,
      mod: formatSigned(derived.abilities[key].mod),
      save: formatSigned(derived.saves[key]),
      abilityClass: abilitySources[key].primary ? "pf-ab pf-prime" : "pf-ab",
      disabledAttr,
    })),
    skillRows: [
      ...canonicalSkills.map((skill) => ({
        id: skill.id,
        label: skill.label,
        source: skillSources[skill.id],
        abilityPath: `system.skills.${skill.id}.ability`,
        proficientPath: `system.skills.${skill.id}.proficient`,
        deepeningPath: `system.skills.${skill.id}.deepening`,
        expertisePath: `system.skills.${skill.id}.expertise`,
        bonusPath: `system.skills.${skill.id}.bonus`,
      })),
      ...specializationSkills.map((skill) => ({
        id: skill.id,
        label: skill.label,
        source: skillSources[skill.id],
        abilityPath: skill.abilityPath,
        proficientPath: skill.proficientPath,
        deepeningPath: skill.deepeningPath,
        expertisePath: skill.expertisePath,
        bonusPath: skill.bonusPath,
      })),
    ]
      .map((skill) => {
        const source = skill.source ?? {
          ability: "int" as AbilityKey,
          proficient: false,
          deepening: 0,
          expertise: false,
          bonus: 0,
        };
        const total = derived.skills[skill.id]?.total ?? 0;
        return {
          id: skill.id,
          label: skill.label,
          ability: abilityPrintCode(source.ability),
          abilityPath: skill.abilityPath,
          proficientPath: skill.proficientPath,
          deepeningPath: skill.deepeningPath,
          expertisePath: skill.expertisePath,
          bonusPath: skill.bonusPath,
          proficient: source.proficient,
          deepening: source.deepening ?? 0,
          expertise: source.expertise ?? false,
          bonus: source.bonus ?? 0,
          total: formatSigned(total),
          disabledAttr: disabledAttr as "" | "disabled",
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label)),
    items: {
      weapons: withDisabledAttr(weapons, disabledAttr).map((item) => ({
        ...item,
        id: itemDocumentId(item),
        disabledAttr,
        summary: calculateAttackSummary({
          proficiencyBonus: derived.proficiencyBonus,
          abilityModifiers: abilityMods,
          weaponProficiencies: derived.proficiencies.weapons,
          weapon: {
            category: stringAt(item.system, ["category"], "meleeLight"),
            attackAbility: stringAt(item.system, ["attack", "ability"], "str"),
            damageAbility: stringOrNullAt(item.system, ["damage", "ability"]),
            attackBonus: numberAt(item.system, ["attack", "bonus"], 0),
            damageBonus: numberAt(item.system, ["damage", "bonus"], 0),
            damageFormula: stringAt(item.system, ["damage", "formula"], "1d4"),
            range: {
              normal: numberAt(item.system, ["range", "normal"], 0),
              long: numberAt(item.system, ["range", "long"], 0),
            },
          },
        }),
      })),
      armour: withDisabledAttr(armour, disabledAttr),
      equipment: withDisabledAttr(
        itemList.filter((item) => item.type === "equipment"),
        disabledAttr,
      ),
      features: withDisabledAttr(features, disabledAttr),
      feats: withDisabledAttr(feats, disabledAttr),
      flaws: withDisabledAttr(flaws, disabledAttr),
      traits: withDisabledAttr(traits, disabledAttr),
      bodyModifications: withDisabledAttr(bodyModifications, disabledAttr),
      magicStreams: withDisabledAttr(magicStreams, disabledAttr),
      magicAbilities: withDisabledAttr(magicAbilities, disabledAttr),
    },
  };
}

export function resolveSheetRoll(
  target: { dataset: { rollKind?: string; key?: string; label?: string } },
  context: CharacterSheetContext,
): SheetRollRequest | null {
  const kind = target.dataset.rollKind;
  const key = target.dataset.key;
  const label = target.dataset.label ?? "Pivot Roll";

  if (kind === "ability" && isAbilityKey(key)) {
    return {
      kind: "d20",
      rollKind: "ability",
      label,
      modifier: context.derived.abilities[key].mod,
      applyAttackCrit: false,
    };
  }
  if (kind === "save" && isAbilityKey(key)) {
    return {
      kind: "d20",
      rollKind: "save",
      label,
      modifier: context.derived.saves[key],
      applyAttackCrit: false,
    };
  }
  if (kind === "skill" && key) {
    return {
      kind: "d20",
      rollKind: "skill",
      label,
      modifier: context.derived.skills[key]?.total ?? 0,
      applyAttackCrit: false,
    };
  }
  if (kind === "initiative") {
    return {
      kind: "d20",
      rollKind: "initiative",
      label,
      modifier: context.derived.initiative,
      applyAttackCrit: false,
    };
  }
  if (kind === "weaponAttack" && key) {
    const weapon = context.items.weapons.find((item) => item.id === key);
    return {
      kind: "d20",
      rollKind: "weaponAttack",
      label,
      modifier: weapon?.summary.bth ?? 0,
      applyAttackCrit: true,
    };
  }
  if (kind === "weaponDamage" && key) {
    const weapon = context.items.weapons.find((item) => item.id === key);
    if (!weapon) return null;
    const bonus = weapon.summary.btd;
    return {
      kind: "formula",
      rollKind: "weaponDamage",
      label,
      formula: `${weapon.summary.damageFormula}${bonus >= 0 ? "+" : ""}${bonus}`,
    };
  }
  if (kind === "magicAbility" && key) {
    const ability = context.items.magicAbilities.find((item) => item.id === key);
    const formula = stringAt(ability?.system ?? {}, ["roll"], "");
    if (!formula) return null;
    return {
      kind: "formula",
      rollKind: "magicAbility",
      label,
      formula,
    };
  }

  return null;
}

export function buildRollModeDialogContent(localize: (key: string) => string): string {
  const options = ROLL_MODES.map((mode) => {
    const checked = mode === "normal" ? " checked" : "";
    return `<label><input type="radio" name="mode" value="${mode}"${checked}> ${escapeHtml(
      localize(ROLL_MODE_LABEL_KEYS[mode]),
    )}</label>`;
  }).join("");
  return `<fieldset class="pf-roll-mode-dialog"><legend>${escapeHtml(
    localize("PIVOT.RollDialog.Title"),
  )}</legend>${options}</fieldset>`;
}

export function buildD20ChatFlavor(input: {
  label: string;
  mode: RollMode;
  kept: number;
  modifier: number;
  total: number;
  attackCrit: "hit" | "miss" | null;
  localize: (key: string) => string;
}): string {
  const parts = [
    `${escapeHtml(input.label)} (${escapeHtml(input.localize(ROLL_MODE_LABEL_KEYS[input.mode]))})`,
    `${escapeHtml(input.localize("PIVOT.Chat.KeptD20"))}: ${input.kept}`,
    `${escapeHtml(input.localize("PIVOT.Chat.Modifier"))}: ${formatSigned(input.modifier)}`,
    `${escapeHtml(input.localize("PIVOT.Chat.Total"))}: ${input.total}`,
  ];
  if (input.attackCrit === "hit") {
    parts.push(escapeHtml(input.localize("PIVOT.Chat.AutoHit")));
  }
  if (input.attackCrit === "miss") {
    parts.push(escapeHtml(input.localize("PIVOT.Chat.AutoMiss")));
  }
  return parts.join(" — ");
}

export function naturalResultsFromRoll(roll: {
  dice?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
  terms?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
}): number[] {
  const pools = roll.dice?.length ? roll.dice : (roll.terms ?? []);
  const results: number[] = [];
  for (const die of pools) {
    if (die.faces !== 20) continue;
    for (const entry of die.results ?? []) {
      if (typeof entry.result === "number") results.push(entry.result);
    }
  }
  return results;
}

export function nextResourceValue(
  path: string,
  current: number,
  delta: number,
  poolMax: number,
): number {
  if (path === POOL_VALUE_PATH) {
    if (delta < 0) return spendBoundedResource(current, Math.abs(delta));
    return recoverBoundedResource(current, poolMax, delta);
  }
  if (!Number.isFinite(delta)) return current;
  return Math.max(0, current + delta);
}

export async function rollInitiativeWithDiceAnimation(options: {
  actor: ActorLike;
  roll: {
    toMessage: (
      data: Record<string, unknown>,
      options?: { messageMode?: string; create?: boolean },
    ) => Promise<unknown>;
  };
  total: number;
  flavor: string;
  combat: CombatLike | null | undefined;
  notify: (level: "warn" | "error", message: string) => void;
  localize: (key: string) => string;
}): Promise<void> {
  const { actor, roll, total, flavor, combat, notify, localize } = options;

  const game = globalThis as typeof globalThis & {
    game?: { settings?: { get?: (scope: string, key: string) => unknown } };
  };
  const rawMode = game.game?.settings?.get?.("core", "messageMode");
  const messageMode = typeof rawMode === "string" ? rawMode : "public";

  // create:false so toMessage applies visibility and we create the one message Dice So Nice waits on.
  const chatData = (await roll.toMessage(
    { speaker: speakerForActor(actor), flavor, flags: { "core.initiativeRoll": true } },
    { messageMode, create: false },
  )) as Record<string, unknown>;

  const ChatMessage = (
    globalThis as typeof globalThis & {
      ChatMessage?: {
        implementation?: {
          create?: (data: Record<string, unknown>) => Promise<unknown>;
          createDocuments?: (data: unknown[]) => Promise<unknown>;
        };
        create?: (data: Record<string, unknown>) => Promise<unknown>;
        createDocuments?: (data: unknown[]) => Promise<unknown>;
      };
    }
  ).ChatMessage;

  // Create exactly one message (Foundry v14 class-bound create)
  const Cls = ChatMessage?.implementation ?? ChatMessage;
  let message: { id?: string } | undefined;
  if (Cls?.create) {
    message = (await Cls.create(chatData)) as { id?: string } | undefined;
  } else if (Cls?.createDocuments) {
    const created = await Cls.createDocuments([chatData]);
    message = (Array.isArray(created) ? created[0] : undefined) as { id?: string } | undefined;
  }

  // Wait for Dice So Nice animation on that message
  if (message?.id) {
    await waitForDiceSoNiceAnimation(message.id);
  }

  // Update combatant initiative after animation
  await applyInitiativeRollToCombat({
    actorId: actorDocumentId(actor),
    total,
    combat,
    notify,
    localize,
  });
}

export async function applyInitiativeRollToCombat(options: {
  actorId: string | undefined;
  total: number;
  combat: CombatLike | null | undefined;
  notify: (level: "warn" | "error", message: string) => void;
  localize: (key: string) => string;
}): Promise<"updated" | "skipped"> {
  const { actorId, total, combat, notify, localize } = options;
  if (!combat) {
    notify("warn", localize("PIVOT.Combat.NoActiveCombat"));
    return "skipped";
  }
  if (!actorId) {
    notify("warn", localize("PIVOT.Combat.NoCombatant"));
    return "skipped";
  }

  const combatants = getCombatants(combat);
  const selection = selectInitiativeCombatant(
    actorId,
    combatants.map((combatant) => ({
      id: combatant.id ?? "",
      actorId: combatant.actorId ?? null,
    })),
  );

  if (selection.kind === "none") {
    notify("warn", localize("PIVOT.Combat.NoCombatant"));
    return "skipped";
  }
  if (selection.kind === "ambiguous") {
    notify("warn", localize("PIVOT.Combat.MultipleCombatants"));
    return "skipped";
  }

  const combatant = combatants.find((candidate) => candidate.id === selection.combatantId);
  try {
    if (!combatant?.update) {
      notify("error", localize("PIVOT.Combat.InitiativeUpdateFailed"));
      return "skipped";
    }
    await combatant.update({ initiative: total });
  } catch {
    notify("error", localize("PIVOT.Combat.InitiativeUpdateFailed"));
    return "skipped";
  }
  return "updated";
}

export function createEmbeddedItemData(type: string, category?: string): Record<string, unknown> {
  const nameByType: Record<string, string> = {
    weapon: "New Weapon",
    armour: "New Armour",
    equipment: "New Equipment",
    feature: "New Feature",
    magicStream: "New Magic Stream",
    magicAbility: "New Magic Ability",
  };
  const data: Record<string, unknown> = {
    name:
      type === "feature" && category === "other" ? "New Trait" : (nameByType[type] ?? "New Item"),
    type,
  };
  if (category) data.system = { category };
  return data;
}

function getSheetDocument(sheet: object): ActorLike {
  const candidate = sheet as { document?: ActorLike; actor?: ActorLike };
  const actor = candidate.document ?? candidate.actor;
  if (!actor) throw new Error("PivotCharacterSheet requires an Actor document.");
  return actor;
}

async function submitDocumentForm(
  this: {
    document?: {
      _source?: unknown;
      toObject?: () => unknown;
      update?: (data: Record<string, unknown>) => Promise<unknown>;
    };
  },
  _event: Event,
  _form: HTMLFormElement,
  formData: { object?: Record<string, unknown> },
): Promise<unknown> {
  const submitted = expandObject(
    normalizeSheetSubmitData(formData.object ?? {}, documentSource(this.document)),
  );
  const changed = diffSubmitAgainstSource(this.document, submitted);
  if (Object.keys(changed).length === 0) return undefined;
  return this.document?.update?.(changed);
}

function expandObject(data: Record<string, unknown>): Record<string, unknown> {
  const expand = foundryUtils()?.expandObject;
  if (expand) {
    const expanded = expand(data);
    return isDataRecord(expanded) ? expanded : {};
  }
  const expanded: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    setDeep(expanded, key, isDataRecord(value) ? expandObject(value) : value);
  }
  return expanded;
}

function setDeep(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (!isDataRecord(next)) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  const leaf = parts.at(-1);
  if (leaf) current[leaf] = value;
}

function foundryUtils():
  | {
      diffObject?: (original: unknown, other: unknown) => unknown;
      expandObject?: (data: Record<string, unknown>) => unknown;
    }
  | undefined {
  return (
    globalThis as {
      foundry?: {
        utils?: {
          diffObject?: (original: unknown, other: unknown) => unknown;
          expandObject?: (data: Record<string, unknown>) => unknown;
        };
      };
    }
  ).foundry?.utils;
}

function diffSubmitAgainstSource(
  document: { _source?: unknown; toObject?: () => unknown } | undefined,
  submitted: Record<string, unknown>,
): Record<string, unknown> {
  const source = documentSource(document);
  const utils = foundryUtils();
  const diff = utils?.diffObject
    ? utils.diffObject(source, submitted)
    : diffObject(source, submitted);
  return isDataRecord(diff) ? diff : {};
}

function documentSource(
  document:
    | {
        _source?: unknown;
        toObject?: () => unknown;
      }
    | undefined,
): Record<string, unknown> {
  if (isDataRecord(document?._source)) return document._source;
  if (typeof document?.toObject !== "function") return {};
  try {
    const value = document.toObject();
    return isDataRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function diffObject(original: unknown, other: unknown): Record<string, unknown> {
  if (!isDataRecord(other)) return {};
  const base = isDataRecord(original) ? original : {};
  const diff: Record<string, unknown> = {};
  for (const key of Object.keys(other)) {
    const value = other[key];
    const previous = base[key];
    if (isDataRecord(value)) {
      const nested = diffObject(previous, value);
      if (Object.keys(nested).length > 0) diff[key] = nested;
      continue;
    }
    if (Array.isArray(value) || Array.isArray(previous)) {
      if (!sameValue(previous, value)) diff[key] = value;
      continue;
    }
    if (previous !== value) diff[key] = value;
  }
  return diff;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isDataRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeSheetSubmitData(
  data: Record<string, unknown>,
  source: Record<string, unknown> = {},
): Record<string, unknown> {
  const normalized = { ...data };
  const languagesPath = ["system", "identity", "languagesText"];
  const instrumentsPath = ["system", "proficiencies", "instrumentsText"];
  const academiaPath = ["system", "skillSpecializations", "academiaText"];
  const craftingPath = ["system", "skillSpecializations", "craftingText"];
  const languages = readSubmitPath(normalized, languagesPath);
  const instruments = readSubmitPath(normalized, instrumentsPath);
  const academia = readSubmitPath(normalized, academiaPath);
  const crafting = readSubmitPath(normalized, craftingPath);

  if (typeof languages === "string") {
    setSubmitPath(
      normalized,
      languagesPath,
      ["system", "identity", "languages"],
      splitList(languages),
    );
    deleteSubmitPath(normalized, languagesPath);
  }

  if (typeof instruments === "string") {
    setSubmitPath(
      normalized,
      instrumentsPath,
      ["system", "proficiencies", "instruments"],
      splitList(instruments),
    );
    deleteSubmitPath(normalized, instrumentsPath);
  }

  if (typeof academia === "string") {
    setSubmitPath(
      normalized,
      academiaPath,
      ["system", "skillSpecializations", "academia"],
      specializationEntries(
        splitList(academia),
        "academia",
        storedSpecializationEntries(source, "academia"),
        readSubmitPath(normalized, ["system", "skillSpecializations", "academia"]),
      ),
    );
    deleteSubmitPath(normalized, academiaPath);
  }

  if (typeof crafting === "string") {
    setSubmitPath(
      normalized,
      craftingPath,
      ["system", "skillSpecializations", "crafting"],
      specializationEntries(
        splitList(crafting),
        "crafting",
        storedSpecializationEntries(source, "crafting"),
        readSubmitPath(normalized, ["system", "skillSpecializations", "crafting"]),
      ),
    );
    deleteSubmitPath(normalized, craftingPath);
  }

  return normalized;
}

async function rollAction(
  this: { document?: ActorLike },
  event: PointerEvent,
  target: HTMLElement,
): Promise<void> {
  event.preventDefault();
  const actor = this.document ?? getSheetDocument(this);
  const context = prepareCharacterSheetContext(actor);
  const request = resolveSheetRoll(target, context);
  if (!request) return;
  const RollConstructor = getRollConstructor();
  if (!RollConstructor) return;

  if (request.kind === "formula") {
    if (request.rollKind === "weaponDamage") {
      await damageRollDialog(actor, request.formula);
      return;
    }
    const roll = new RollConstructor(request.formula);
    await roll.evaluate();
    await roll.toMessage({
      speaker: speakerForActor(context.actor),
      flavor: request.label,
    });
    return;
  }

  const mode = await promptRollMode();
  if (!mode) return;

  if (request.rollKind === "initiative") {
    await rollSheetInitiative({
      actor,
      RollConstructor,
      mode,
      modifier: request.modifier,
      label: request.label,
      combat: getActiveCombat(),
    });
    return;
  }

  const resolution = dicePoolForRollMode(mode);
  const poolRoll = new RollConstructor(d20PoolFormula(resolution.dieCount));
  await poolRoll.evaluate();
  const kept = selectKeptD20(naturalResultsFromRoll(poolRoll), resolution);
  const total = kept + request.modifier;
  const attackCrit = request.applyAttackCrit ? applyAttackCrit(kept) : null;
  const flavor = buildD20ChatFlavor({
    label: request.label,
    mode,
    kept,
    modifier: request.modifier,
    total,
    attackCrit,
    localize: localizeText,
  });

  const resultRoll = new RollConstructor(`${kept}${formatSigned(request.modifier)}`);
  await resultRoll.evaluate();

  const ChatMessage = getChatMessageConstructor();
  if (!ChatMessage) return;

  const messageData = {
    speaker: speakerForActor(context.actor),
    flavor,
    content: await resultRoll.render(),
    rolls: [poolRoll],
  };
  applyRollMode(messageData, getRollMode());
  await ChatMessage.create(messageData);
}

/**
 * Initiative formula with real d20 terms so Dice So Nice animates every rolled die.
 * Keep modifiers mirror selectKeptD20: highest -> kh1, lowest -> kl1, single -> plain.
 */
export function initiativeRollFormula(resolution: DicePoolResolution, modifier: number): string {
  const keep = resolution.pick === "highest" ? "kh1" : resolution.pick === "lowest" ? "kl1" : "";
  return `${d20PoolFormula(resolution.dieCount)}${keep}${formatSigned(modifier)}`;
}

type InitiativeRoll = {
  evaluate: () => Promise<unknown>;
  dice?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
  terms?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
  toMessage: (
    data: Record<string, unknown>,
    options?: { messageMode?: string; create?: boolean },
  ) => Promise<unknown>;
};

export async function rollSheetInitiative(options: {
  actor: ActorLike;
  RollConstructor: new (formula: string) => unknown;
  mode: RollMode;
  modifier: number;
  label: string;
  combat: CombatLike | null | undefined;
}): Promise<{ kept: number; total: number }> {
  const { actor, mode, modifier, label, combat } = options;
  const resolution = dicePoolForRollMode(mode);
  const roll = new options.RollConstructor(
    initiativeRollFormula(resolution, modifier),
  ) as InitiativeRoll;
  await roll.evaluate();
  const kept = selectKeptD20(naturalResultsFromRoll(roll), resolution);
  const total = kept + modifier;
  const flavor = buildD20ChatFlavor({
    label,
    mode,
    kept,
    modifier,
    total,
    attackCrit: null,
    localize: localizeText,
  });
  await rollInitiativeWithDiceAnimation({
    actor,
    roll,
    total,
    flavor,
    combat,
    notify: notifyUser,
    localize: localizeText,
  });
  return { kept, total };
}

async function adjustResourceAction(
  this: { document?: ActorLike },
  event: PointerEvent,
  target: HTMLElement,
): Promise<void> {
  event.preventDefault();
  const actor = this.document ?? getSheetDocument(this);
  const path = target.dataset.path;
  const delta = Number(target.dataset.delta ?? 0);
  if (!path || !Number.isFinite(delta)) return;
  const current = numberAt(actor.system, path.split("."), 0);
  const poolMax = prepareCharacterSheetContext(actor).derived.pool.max;
  await actor.update?.({
    [`system.${path}`]: nextResourceValue(path, current, delta, poolMax),
  });
}

async function recoverPoolLongRestAction(
  this: { document?: ActorLike },
  event: PointerEvent,
): Promise<void> {
  event.preventDefault();
  const actor = this.document ?? getSheetDocument(this);
  const current = numberAt(actor.system, ["resources", "pool", "value"], 0);
  const poolMax = prepareCharacterSheetContext(actor).derived.pool.max;
  const next = recoverPoolOnLongRest(current, poolMax);
  if (next === current) {
    notifyUser("info", localizeText("PIVOT.Notifications.PoolAlreadyFull"));
    return;
  }
  await actor.update?.({ "system.resources.pool.value": next });
}

async function createItemAction(
  this: { document?: ActorLike },
  event: PointerEvent,
  target: HTMLElement,
): Promise<void> {
  event.preventDefault();
  const type = target.dataset.type;
  if (!type) return;
  const [item] =
    ((await (this.document ?? getSheetDocument(this)).createEmbeddedDocuments?.("Item", [
      createEmbeddedItemData(type, target.dataset.category),
    ])) as ItemLike[] | undefined) ?? [];
  item?.sheet?.render?.(true);
}

async function openItemAction(
  this: { document?: ActorLike },
  event: PointerEvent,
  target: HTMLElement,
): Promise<void> {
  event.preventDefault();
  const id = target.dataset.itemId;
  if (!id) return;
  const item = getActorItems(this.document ?? getSheetDocument(this)).find(
    (item) => item.id === id,
  );
  item?.sheet?.render?.(true);
}

async function deleteItemAction(
  this: { document?: ActorLike },
  event: PointerEvent,
  target: HTMLElement,
): Promise<void> {
  event.preventDefault();
  const id = target.dataset.itemId;
  if (!id) return;
  await (this.document ?? getSheetDocument(this)).deleteEmbeddedDocuments?.("Item", [id]);
}

function getActorItems(actor: ActorLike): ItemLike[] {
  const items = actor.items;
  if (!items) return [];
  if ("contents" in items) return items.contents;
  return Array.from(items);
}

function objectAt(source: RecordValue, path: string[]): RecordValue {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return {};
    current = current[part];
  }
  return isRecord(current) ? current : {};
}

function numberAt(source: RecordValue, path: string[], fallback: number): number {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return fallback;
    current = current[part];
  }
  return typeof current === "number" && Number.isFinite(current) ? current : fallback;
}

function stringAt(source: RecordValue, path: string[], fallback: string): string {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return fallback;
    current = current[part];
  }
  return typeof current === "string" ? current : fallback;
}

function stringOrNullAt(source: RecordValue, path: string[]): string | null {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return null;
    current = current[part];
  }
  return typeof current === "string" ? current : null;
}

function booleanAt(source: RecordValue, path: string[], fallback: boolean): boolean {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return fallback;
    current = current[part];
  }
  return typeof current === "boolean" ? current : fallback;
}

function stringArrayAt(source: RecordValue, path: string[]): string[] {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return [];
    current = current[part];
  }
  return Array.isArray(current)
    ? current.filter((value): value is string => typeof value === "string")
    : [];
}

function specializationNamesAt(source: RecordValue, path: string[]): string[] {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return [];
    current = current[part];
  }
  if (!Array.isArray(current)) return [];
  return current.flatMap((value) => {
    if (typeof value === "string") return [value];
    if (isRecord(value) && typeof value.name === "string") return [value.name];
    return [];
  });
}

function storedSpecializationEntries(
  source: Record<string, unknown>,
  group: "academia" | "crafting",
): Array<Record<string, unknown>> {
  const value = readPath(source, ["system", "skillSpecializations", group]);
  if (!Array.isArray(value)) return [];
  return value.filter(isDataRecord);
}

function specializationMatchKey(name: string): string {
  return name.trim().toLowerCase();
}

function specializationEntries(
  names: string[],
  group: "academia" | "crafting",
  existing: Array<Record<string, unknown>> = [],
  formEntries: unknown = [],
): Array<Record<string, unknown>> {
  const remainingByKey = new Map<string, Array<Record<string, unknown>>>();
  for (const entry of existing) {
    if (typeof entry.name !== "string") continue;
    const key = specializationMatchKey(entry.name);
    const queue = remainingByKey.get(key);
    if (queue) queue.push(entry);
    else remainingByKey.set(key, [entry]);
  }
  // Form rows line up with the stored rows only while the name list keeps its order.
  const submitted = Array.isArray(formEntries) ? formEntries : [];
  const sameOrder =
    names.length === existing.length &&
    names.every(
      (name, index) =>
        typeof existing[index]?.name === "string" &&
        specializationMatchKey(existing[index].name) === specializationMatchKey(name),
    );
  return names.map((name, index) => {
    const stored = remainingByKey.get(specializationMatchKey(name))?.shift();
    const ability = group === "crafting" ? craftingAbility(name) : undefined;
    const entry: Record<string, unknown> = stored
      ? { ...stored, name, ...(ability ? { ability } : {}) }
      : {
          name,
          ability: ability ?? "int",
          proficient: true,
          deepening: 0,
          expertise: false,
          bonus: 0,
        };
    const form = sameOrder ? submitted[index] : undefined;
    if (!isDataRecord(form)) return entry;
    if (typeof form.proficient === "boolean") entry.proficient = form.proficient;
    if (typeof form.expertise === "boolean") entry.expertise = form.expertise;
    if (typeof form.deepening === "number" && Number.isFinite(form.deepening)) {
      entry.deepening = form.deepening;
    }
    if (typeof form.bonus === "number" && Number.isFinite(form.bonus)) entry.bonus = form.bonus;
    return entry;
  });
}

function readSpecializationSkills(system: RecordValue): Array<{
  id: string;
  label: string;
  ability: AbilityKey;
  proficient: boolean;
  deepening: number;
  expertise: boolean;
  bonus: number;
  abilityPath: string;
  proficientPath: string;
  deepeningPath: string;
  expertisePath: string;
  bonusPath: string;
}> {
  return (["academia", "crafting"] as const).flatMap((group) => {
    const entries = specializationRecords(system, ["skillSpecializations", group]);
    return entries.flatMap((entry, index) => {
      const name = typeof entry.name === "string" ? entry.name.trim() : "";
      if (!name) return [];
      const storedAbility = isAbilityKey(entry.ability) ? entry.ability : "int";
      const ability = group === "academia" ? "int" : (craftingAbility(name) ?? storedAbility);
      const base = `system.skillSpecializations.${group}.${index}`;
      return [
        {
          id: `${group}:${name}`,
          label: name,
          ability,
          proficient: entry.proficient !== false,
          deepening: typeof entry.deepening === "number" ? entry.deepening : 0,
          expertise: entry.expertise === true,
          bonus: typeof entry.bonus === "number" ? entry.bonus : 0,
          abilityPath: `${base}.ability`,
          proficientPath: `${base}.proficient`,
          deepeningPath: `${base}.deepening`,
          expertisePath: `${base}.expertise`,
          bonusPath: `${base}.bonus`,
        },
      ];
    });
  });
}

function specializationRecords(source: RecordValue, path: string[]): RecordValue[] {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return [];
    current = current[part];
  }
  if (!Array.isArray(current)) return [];
  return current.filter(isRecord);
}

function withDisabledAttr<T extends ItemLike>(
  items: T[],
  disabledAttr: "" | "disabled",
): Array<T & { disabledAttr: "" | "disabled" }> {
  return items.map((item) => ({ ...item, id: itemDocumentId(item), disabledAttr }));
}

function itemDocumentId(item: ItemLike): string | undefined {
  return item.id ?? item._id;
}

function abilityAt(source: RecordValue, path: string[], fallback: AbilityKey): AbilityKey {
  const value = stringAt(source, path, fallback);
  return isAbilityKey(value) ? value : fallback;
}

function nullableAbilityAt(source: RecordValue, path: string[]): AbilityKey | null {
  const value = stringAt(source, path, "");
  return isAbilityKey(value) ? value : null;
}

function magicAbility(system: RecordValue): AbilityKey {
  return nullableAbilityAt(system, ["magic", "ability"]) ?? "int";
}

function passiveModeAt(source: RecordValue, path: string[]): PassivePerceptionMode {
  const value = stringAt(source, path, "normal");
  if (value === "advantage" || value === "disadvantage") return value;
  return "normal";
}

function isAbilityKey(value: unknown): value is AbilityKey {
  return typeof value === "string" && abilities.some((ability) => ability.key === value);
}

function isRecord(value: unknown): value is RecordValue {
  return typeof value === "object" && value !== null;
}

function actorDocumentId(actor: ActorLike): string | undefined {
  return actor.id ?? actor._id;
}

function getCombatants(combat: CombatLike): CombatantLike[] {
  const combatants = combat.combatants;
  if (!combatants) return [];
  if ("contents" in combatants) return combatants.contents;
  return Array.from(combatants);
}

function getActiveCombat(): CombatLike | null {
  const game = globalThis as typeof globalThis & {
    game?: {
      combat?: CombatLike | null;
      combats?: {
        active?: CombatLike | null;
        viewed?: CombatLike | null;
        contents?: Iterable<CombatLike>;
      };
    };
  };
  return resolveActiveCombat(game.game) as CombatLike | null;
}

function getChatMessageConstructor():
  | {
      new (data: Record<string, unknown>): { id?: string };
      create(data: Record<string, unknown>): Promise<{ id?: string }>;
    }
  | undefined {
  const globals = globalThis as typeof globalThis & {
    ChatMessage?: {
      new (data: Record<string, unknown>): { id?: string };
      create(data: Record<string, unknown>): Promise<{ id?: string }>;
    };
  };
  return globals.ChatMessage;
}

function applyRollMode(messageData: Record<string, unknown>, rollMode?: string): void {
  applyChatMessageMode(messageData, rollMode ?? getRollMode());
}

function getRollMode(): string {
  const globals = globalThis as typeof globalThis & {
    game?: {
      settings?: {
        get?: (scope: string, key: string) => unknown;
      };
    };
  };
  const mode = globals.game?.settings?.get?.("core", "messageMode");
  return typeof mode === "string" ? mode : "public";
}

function getRollConstructor():
  | (new (formula: string) => {
      evaluate(options?: Record<string, unknown>): Promise<unknown>;
      toMessage(message?: Record<string, unknown>): Promise<unknown>;
      render(): Promise<string>;
      dice?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
      terms?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
    })
  | undefined {
  const globals = globalThis as typeof globalThis & {
    Roll?: new (formula: string) => {
      evaluate(options?: Record<string, unknown>): Promise<unknown>;
      toMessage(message?: Record<string, unknown>): Promise<unknown>;
      render(): Promise<string>;
      dice?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
      terms?: readonly { faces?: number; results?: readonly { result?: number }[] }[];
    };
  };
  return globals.Roll;
}

export async function promptRollMode(): Promise<RollMode | null> {
  const foundry = globalThis as typeof globalThis & {
    foundry?: {
      applications?: {
        api?: {
          DialogV2?: {
            prompt: (config: Record<string, unknown>) => Promise<unknown>;
          };
        };
      };
    };
  };
  const DialogV2 = foundry.foundry?.applications?.api?.DialogV2;
  if (!DialogV2) return null;

  try {
    const result = await DialogV2.prompt({
      window: { title: localizeText("PIVOT.RollDialog.Title") },
      classes: ["pivot-fantasy", "pf-sheet"],
      content: buildRollModeDialogContent(localizeText),
      ok: {
        label: localizeText("PIVOT.RollDialog.Roll"),
        callback: (_event: unknown, button: { form?: HTMLFormElement }) => {
          const selected = button.form?.querySelector("input[name='mode']:checked");
          const value = selected && "value" in selected ? String(selected.value) : "normal";
          return parseRollMode(value) ?? "normal";
        },
      },
      buttons: [
        {
          action: "cancel",
          label: localizeText("PIVOT.RollDialog.Cancel"),
          callback: () => null,
        },
      ],
      rejectClose: false,
      render: presentRenderedDialog,
    });
    return parseRollMode(result);
  } catch {
    return null;
  }
}

function localizeText(key: string): string {
  const game = globalThis as typeof globalThis & {
    game?: { i18n?: { localize?: (path: string) => string } };
  };
  return game.game?.i18n?.localize?.(key) || key;
}

function notifyUser(level: "info" | "warn" | "error", message: string): void {
  const ui = globalThis as typeof globalThis & {
    ui?: {
      notifications?: {
        info?: (text: string) => void;
        warn?: (text: string) => void;
        error?: (text: string) => void;
      };
    };
  };
  ui.ui?.notifications?.[level]?.(message);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatSigned(value: number): string {
  return value >= 0 ? `+${value}` : String(value);
}

function speakerForActor(actor: ActorLike): Record<string, unknown> {
  const globals = globalThis as typeof globalThis & {
    ChatMessage?: { getSpeaker?: (options: { actor: ActorLike }) => Record<string, unknown> };
  };
  const ChatMessage = globals.ChatMessage as
    { getSpeaker?: (options: { actor: ActorLike }) => Record<string, unknown> } | undefined;
  return ChatMessage?.getSpeaker?.({ actor }) ?? { alias: actor.name };
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function readPath(source: Record<string, unknown>, path: string[]): unknown {
  let current: unknown = source;
  for (const part of path) {
    if (!isRecord(current)) return undefined;
    current = current[part];
  }
  return current;
}

function readSubmitPath(source: Record<string, unknown>, path: string[]): unknown {
  const flatPath = path.join(".");
  if (Object.hasOwn(source, flatPath)) return source[flatPath];
  return readPath(source, path);
}

function setSubmitPath(
  source: Record<string, unknown>,
  originalPath: string[],
  targetPath: string[],
  value: unknown,
): void {
  const flatOriginalPath = originalPath.join(".");
  if (Object.hasOwn(source, flatOriginalPath)) {
    source[targetPath.join(".")] = value;
    return;
  }

  setPath(source, targetPath, value);
}

function setPath(source: Record<string, unknown>, path: string[], value: unknown): void {
  let current = source;
  for (const part of path.slice(0, -1)) {
    const next = current[part];
    if (!isRecord(next)) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  const final = path[path.length - 1];
  if (final) current[final] = value;
}

function deleteSubmitPath(source: Record<string, unknown>, path: string[]): void {
  const flatPath = path.join(".");
  if (Object.hasOwn(source, flatPath)) {
    Reflect.deleteProperty(source, flatPath);
    return;
  }

  deletePath(source, path);
}

function fillPercent(value: number, max: number): number {
  if (!(max > 0)) return 0;
  return Math.max(0, Math.min(100, Math.round((value / max) * 100)));
}

function deathSavePips(filled: number): boolean[] {
  const count = Math.max(0, Math.min(3, Math.trunc(filled)));
  return [count > 0, count > 1, count > 2];
}

function deletePath(source: Record<string, unknown>, path: string[]): void {
  let current: unknown = source;
  for (const part of path.slice(0, -1)) {
    if (!isRecord(current)) return;
    current = current[part];
  }
  const final = path[path.length - 1];
  if (final && isRecord(current)) Reflect.deleteProperty(current, final);
}

async function callOptionalSuper(
  instance: object,
  method: string,
  options: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const proto = Object.getPrototypeOf(Object.getPrototypeOf(instance)) as Record<
    string,
    unknown
  > | null;
  const fn = proto?.[method];
  if (typeof fn !== "function") return {};
  const result = (await Reflect.apply(fn, instance, [options])) as unknown;
  return isRecord(result) ? result : {};
}
