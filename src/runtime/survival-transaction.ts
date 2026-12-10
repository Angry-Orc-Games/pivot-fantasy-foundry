import { SURVIVAL_WRITE_OPTIONS } from "../config";
import {
  readEffectiveSurvival,
  readSurvival,
  validateSurvival,
  type SurvivalState,
} from "../rules/survival";
import { runtime } from "./ui";

export interface SurvivalActor {
  uuid?: string;
  token?: { name?: string };
  name: string;
  type: string;
  isOwner?: boolean;
  system: Record<string, unknown>;
  update?: (data: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>;
}

function survivalUpdate(s: SurvivalState): Record<string, unknown> {
  return {
    "system.attributes.hp.value": s.hp,
    "system.attributes.hp.temp": s.temp,
    "system.attributes.deathSaves.successes": s.successes,
    "system.attributes.deathSaves.failures": s.failures,
    "system.attributes.deathSaves.status": s.status,
  };
}

/** What the caller wants written: the next Survival state plus any non-survival fields. */
export interface SurvivalChange {
  next: SurvivalState;
  extra?: Record<string, unknown>;
}

export interface SurvivalTransactionOptions {
  /** Only a GM may run this transaction (a Survival correction). */
  gmOnly?: boolean;
  /** Other fields the change depends on; a change to them refuses the write, as survival does. */
  watch?: () => unknown;
  /** A caller's own precondition, checked with ownership and the snapshot just before the write. */
  stillValid?: () => boolean;
}

export type SurvivalOutcome =
  "updated" | "busy" | "denied" | "changed" | "invalid" | "cancelled" | "failed";

export interface SurvivalTransactionResult {
  outcome: SurvivalOutcome;
  /** The effective survival state the change started from. */
  before?: SurvivalState;
  /** The state written, when the outcome is "updated" or "failed". */
  after?: SurvivalState;
}

function valueAt(root: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((node, key) => {
    return typeof node === "object" && node !== null
      ? (node as Record<string, unknown>)[key]
      : undefined;
  }, root);
}

function alreadyHolds(actor: SurvivalActor, data: Record<string, unknown>): boolean {
  return Object.entries(data).every(([path, value]) => valueAt(actor, path) === value);
}

/**
 * Local guard only: Foundry offers no cross-client transaction, so another client can still
 * write between our snapshot and our update. The snapshot check narrows that window.
 */
const busy = new Set<string>();

/**
 * Run one Survival transaction on a Character: take the lock, hand the effective survival
 * state to `change` (which may open dialogs and roll dice), then recheck and make one write.
 * A rejected write may still have committed on the server, so it is reported, never retried.
 */
export async function runSurvivalTransaction(
  actor: SurvivalActor,
  change: (state: SurvivalState) => Promise<SurvivalChange | null> | SurvivalChange | null,
  options: SurvivalTransactionOptions = {},
): Promise<SurvivalTransactionResult> {
  const uuid = actor.uuid;
  const permitted = (): boolean =>
    actor.isOwner === true &&
    actor.update !== undefined &&
    (!options.gmOnly || runtime().game?.user?.isGM === true);
  if (!uuid || !permitted()) return { outcome: "denied" };
  if (busy.has(uuid)) return { outcome: "busy" };
  busy.add(uuid);
  try {
    const snapshot = (): string => JSON.stringify([readSurvival(actor.system), options.watch?.()]);
    const taken = snapshot();
    const before = readEffectiveSurvival(actor.system);
    let requested: SurvivalChange | null;
    try {
      requested = await change(before);
    } catch (error) {
      return { outcome: error instanceof RangeError ? "invalid" : "failed", before };
    }
    if (!requested) return { outcome: "cancelled", before };
    if (!permitted()) return { outcome: "denied", before };
    if (snapshot() !== taken || options.stillValid?.() === false)
      return { outcome: "changed", before };
    const after = requested.next;
    try {
      validateSurvival(after);
    } catch {
      return { outcome: "invalid", before };
    }
    const data = { ...survivalUpdate(after), ...requested.extra };
    let written: unknown;
    try {
      written = await actor.update?.(data, { ...SURVIVAL_WRITE_OPTIONS });
    } catch {
      return { outcome: "failed", before, after };
    }
    // Foundry resolves to undefined both when a pre-update hook vetoes the write and when
    // nothing changed. Only a document that already holds every written value is a success.
    if (written === undefined && !alreadyHolds(actor, data)) return { outcome: "denied", before };
    return { outcome: "updated", before, after };
  } finally {
    busy.delete(uuid);
  }
}
