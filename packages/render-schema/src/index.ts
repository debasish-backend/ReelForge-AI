import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import manifestSchema from "../manifest.schema.json" with { type: "json" };
import manifestV2Schema from "../manifest-v2.schema.json" with { type: "json" };

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
  strictRequired: false,
});
addFormats(ajv);
const validateV1 = ajv.compile(manifestSchema);
const validateV2 = ajv.compile(manifestV2Schema);
export const validateManifest = (value: unknown): boolean =>
  value !== null &&
  typeof value === "object" &&
  "schemaVersion" in value &&
  (value.schemaVersion === 1
    ? validateV1(value)
    : value.schemaVersion === 2 && validateV2(value));
export type ManifestValidation =
  | { valid: true }
  | { valid: false; errors: string[] };
export function inspectManifest(value: unknown): ManifestValidation {
  if (validateManifest(value)) return { valid: true };
  const version =
    value && typeof value === "object" && "schemaVersion" in value
      ? value.schemaVersion
      : undefined;
  const errors = version === 2 ? validateV2.errors : validateV1.errors;
  return {
    valid: false,
    errors: (errors ?? []).map(
      (error) =>
        `${error.instancePath || "/"} ${error.message ?? "is invalid"}`,
    ),
  };
}
