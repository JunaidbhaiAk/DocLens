// Loaded only when the parser process runs from TypeScript sources (tests, `tsx watch`), where Node
// strips the types itself but does not map the `.js` of an import to the `.ts` file beside it.
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && specifier.endsWith(".js")) {
        return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
      }
      throw err;
    }
  },
});
