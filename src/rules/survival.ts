export const SURVIVAL_STATUSES = ["alive", "dying", "stable", "dead", "unconfirmed"] as const;
export type SurvivalStatus = (typeof SURVIVAL_STATUSES)[number];
export interface SurvivalState {
  hp: number;
  max: number;
  temp: number;
  successes: number;
  failures: number;
  status: SurvivalStatus;
}
export type HealthKind = "damage" | "healing" | "temp";
export function validAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
interface StoredSurvivalSystem {
  attributes?: {
    hp?: { value?: number; max?: number; temp?: number };
    deathSaves?: { successes?: number; failures?: number; status?: string };
  };
}

/**
 * The Survival state as stored on a Character's `system` data. A missing field reads as 0
 * (status "unconfirmed"). A present but non-numeric amount is kept as is, so validation
 * refuses it instead of the reader turning it into a real 0 HP.
 */
export function readSurvival(system: unknown): SurvivalState {
  const attributes = (system as StoredSurvivalSystem | undefined)?.attributes;
  const hp = attributes?.hp;
  const saves = attributes?.deathSaves;
  const status = saves?.status;
  return {
    hp: hp?.value ?? 0,
    max: hp?.max ?? 0,
    temp: hp?.temp ?? 0,
    successes: saves?.successes ?? 0,
    failures: saves?.failures ?? 0,
    status: SURVIVAL_STATUSES.includes(status as SurvivalStatus)
      ? (status as SurvivalStatus)
      : "unconfirmed",
  };
}

/**
 * Effective survival state: align a stale HP / status pair before it is shown or changed.
 * Dying or Stable above 0 HP is leftover from a heal that did not clear status, so the
 * Character is Conscious with cleared counters; Conscious at 0 HP (with a max) is Dying.
 * This does not add Exhaustion: that level belongs to the heal that already raised HP.
 */
export function effectiveSurvival(source: SurvivalState): SurvivalState {
  if (source.hp > 0 && (source.status === "dying" || source.status === "stable")) {
    return { ...source, status: "alive", successes: 0, failures: 0 };
  }
  if (source.hp === 0 && source.status === "alive" && source.max > 0) {
    return { ...source, status: "dying", successes: 0, failures: 0 };
  }
  return source;
}
/** The stored Survival state with a stale HP / status pairing aligned (see effectiveSurvival). */
export function readEffectiveSurvival(system: unknown): SurvivalState {
  return effectiveSurvival(readSurvival(system));
}

/**
 * Repair a new Character's HP pair: an invalid value reads as 0, an invalid or zero maximum
 * becomes the value, and the value never exceeds the maximum.
 */
export function repairHp(hp: { value?: unknown; max?: unknown }): { value: number; max: number } {
  const value = validAmount(hp.value) ? hp.value : 0;
  const max = validAmount(hp.max) && hp.max > 0 ? hp.max : value;
  return { value: Math.min(value, max), max };
}
export function validateSurvival(s: SurvivalState): void {
  if (
    ![s.hp, s.max, s.temp, s.successes, s.failures].every(validAmount) ||
    s.hp > s.max ||
    s.successes > 3 ||
    s.failures > 3 ||
    !SURVIVAL_STATUSES.includes(s.status)
  )
    throw new RangeError("Invalid survival state");
  if (
    (s.hp > 0 && s.status !== "alive" && s.status !== "unconfirmed") ||
    (s.hp === 0 && s.status === "alive" && s.max > 0)
  )
    throw new RangeError("Inconsistent survival state; GM correction required");
}
export function applyHealth(
  raw: SurvivalState,
  kind: HealthKind,
  amount: number,
  critical = false,
  tempChoice?: "keep" | "replace",
): SurvivalState {
  const source = effectiveSurvival(raw);
  validateSurvival(source);
  if (
    !validAmount(amount) ||
    !["damage", "healing", "temp"].includes(kind) ||
    source.status === "unconfirmed"
  )
    throw new RangeError("Invalid health transaction");
  const s = { ...source };
  if (kind === "temp") {
    if (s.temp > 0 && !tempChoice) throw new RangeError("Choose Keep Existing or Replace");
    if (tempChoice !== "keep" || s.temp === 0) s.temp = amount;
    return s;
  }
  if (kind === "healing") {
    if (s.status === "dead") throw new RangeError("Healing cannot resurrect");
    s.hp = Math.min(s.max, s.hp + amount);
    if (s.hp > source.hp) {
      s.successes = 0;
      s.failures = 0;
      s.status = "alive";
    }
    return s;
  }
  if (amount === 0 || s.status === "dead") return s;
  const damage = Math.max(0, amount - s.temp);
  s.temp = Math.max(0, s.temp - amount);
  if (s.hp === 0) {
    s.status = "dying";
    s.failures = Math.min(3, s.failures + (critical ? 2 : 1));
    if (s.failures === 3 || (s.max > 0 && damage >= s.max)) s.status = "dead";
    return s;
  }
  const remainder = damage - s.hp;
  s.hp = Math.max(0, s.hp - damage);
  if (s.hp === 0) {
    s.successes = 0;
    s.failures = 0;
    s.status = remainder >= s.max ? "dead" : "dying";
  }
  return s;
}
export function resolveDeathSave(raw: SurvivalState, natural: number): SurvivalState {
  const source = effectiveSurvival(raw);
  validateSurvival(source);
  if (
    source.max < 1 ||
    source.hp !== 0 ||
    source.status !== "dying" ||
    !Number.isInteger(natural) ||
    natural < 1 ||
    natural > 20
  )
    throw new RangeError("Death save unavailable");
  if (natural === 20) return { ...source, hp: 1, successes: 0, failures: 0, status: "alive" };
  const s = { ...source };
  if (natural >= 10) s.successes++;
  else s.failures = Math.min(3, s.failures + (natural === 1 ? 2 : 1));
  if (s.failures >= 3) s.status = "dead";
  else if (s.successes >= 3) {
    s.status = "stable";
    s.successes = 0;
    s.failures = 0;
  }
  return s;
}
export interface SurvivalCorrection {
  current: SurvivalState;
  requested: Pick<SurvivalState, "hp" | "temp" | "successes" | "failures" | "status">;
}
/** Dying or Stable was requested while HP is still above 0. Temporary HP is not HP. */
export class DyingAboveZeroError extends RangeError {
  constructor() {
    super("Dying and Stable need 0 HP");
  }
}
/**
 * Survival correction: the GM sets the Survival state outright. The GM must choose a
 * confirmed status, and a Stable or Conscious Character keeps no death-save counters.
 * Dying or Stable above 0 HP is refused; temporary HP does not count as HP.
 */
export function correctSurvival({ current, requested }: SurvivalCorrection): SurvivalState {
  if (requested.status === "unconfirmed")
    throw new RangeError(`status must be confirmed by the correction (got ${requested.status})`);
  if (requested.hp > 0 && (requested.status === "dying" || requested.status === "stable"))
    throw new DyingAboveZeroError();
  const next = { ...current, ...requested };
  validateSurvival(next);
  if (next.status === "stable" || next.hp > 0) return { ...next, successes: 0, failures: 0 };
  return next;
}
