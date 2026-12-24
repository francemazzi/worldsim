import { createRequire } from "node:module";

/**
 * Loads an optional peer dependency when a feature first needs it.
 *
 * Importing `worldsim` must not load any driver: a static import here would make every optional
 * driver mandatory for everyone.
 */
export function loadOptionalDriver<T>(specifier: string, feature: string): T {
  const require = createRequire(typeof __filename !== "undefined" ? __filename : import.meta.url);
  const packageName = specifier.split("/")[0]!;
  try {
    require.resolve(specifier);
  } catch (cause) {
    throw new Error(
      `${feature} needs the optional package "${packageName}". Install it with: npm install ${packageName}`,
      { cause },
    );
  }
  return require(specifier) as T;
}
