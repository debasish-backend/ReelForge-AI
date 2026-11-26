import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import manifestSchema from "../manifest.schema.json" with { type: "json" };

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
});
addFormats(ajv);
export const validateManifest = ajv.compile(manifestSchema);
export type ManifestValidation =
  | { valid: true }
  | { valid: false; errors: string[] };
export function inspectManifest(value: unknown): ManifestValidation {
  if (validateManifest(value)) return { valid: true };
  return {
    valid: false,
    errors: (validateManifest.errors ?? []).map(
      (error) =>
        `${error.instancePath || "/"} ${error.message ?? "is invalid"}`,
    ),
  };
}
