import { validateRuntimeConfig } from "../src/runtime-config";
describe("runtime configuration", () => {
  it("requires an absolute storage root and loopback host", () => {
    expect(() =>
      validateRuntimeConfig({
        STORAGE_ROOT: "relative",
        INTERNAL_API_TOKEN: "t".repeat(40),
      }),
    ).toThrow(/absolute/);
    expect(() =>
      validateRuntimeConfig({
        API_HOST: "0.0.0.0",
        STORAGE_ROOT: "C:\\ReelForge\\storage",
        INTERNAL_API_TOKEN: "t".repeat(40),
      }),
    ).toThrow(/loopback/);
    expect(() =>
      validateRuntimeConfig({
        STORAGE_ROOT: "C:\\ReelForge\\storage",
        INTERNAL_API_TOKEN: "short",
      }),
    ).toThrow();
  });
  it("accepts local defaults when root is explicit", () => {
    expect(
      validateRuntimeConfig({
        STORAGE_ROOT: "C:\\ReelForge\\storage",
        INTERNAL_API_TOKEN: "t".repeat(40),
      }).apiHost,
    ).toBe("127.0.0.1");
  });
});
