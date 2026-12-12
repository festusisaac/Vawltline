import { bundledBlueprint } from "./blueprint.generated.js";

// Access to the on-chain blueprint (CIP-57 plutus.json), bundled into this
// library at build time from ../blueprint/plutus.json (see
// scripts/bundle-blueprint.mjs). This module has no Node-only dependencies.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by `aiken build`. Only the fields
 * this library reads are named.
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/** The bundled blueprint; throws if the on-chain component was not built. */
export function getBundledBlueprint(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then the off-chain one.",
    );
  }
  return bundledBlueprint;
}

/**
 * Compiled code of a validator, matched on its "<validator>.<purpose>" suffix
 * (Aiken titles are "<module>.<validator>.<purpose>").
 */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}
