// Property-based tests for desktop i18n placeholder interpolation and language matching (apps/desktop/src/i18nFormat.ts).
import assert from "node:assert/strict";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/node";
import { formatMessage, matchLanguage } from "../apps/desktop/src/i18nFormat.ts";
import en from "../apps/desktop/src/locales/en.json" with { type: "json" };
import zhCN from "../apps/desktop/src/locales/zh-CN.json" with { type: "json" };

const enEntries = Object.entries(en as Record<string, string>);
const parameterizedKeys = enEntries.filter(([key, text]) => !key.endsWith("One") && /\{\w+\}/.test(text));

propTest(
  "formatMessage never double-expands placeholder-like values or regex $-replacements",
  property(
    gen.constantFrom("$&", "$$", "$1", "$`", "$'", "{b}", "{a}", "hello {b} $&"),
    gen.string({ minLength: 1, maxLength: 32, charset: "unicode" }),
    (valA, valB) => {
      const table = { msg: "A={a}|B={b}" };
      const out = formatMessage(table, table, "msg", { a: valA, b: valB });
      assert.equal(out, `A=${valA}|B=${valB}`);
    },
  ),
);

propTest(
  "formatMessage ignores Object.prototype keys when a placeholder is missing from params",
  property(gen.constantFrom("toString", "valueOf", "constructor", "hasOwnProperty"), (protoKey) => {
    const table = { msg: `prefix-{${protoKey}}-suffix` };
    const out = formatMessage(table, table, "msg", { other: "ok" });
    assert.equal(out, `prefix-{${protoKey}}-suffix`);
  }),
);

propTest(
  "every parameterized key in en.json and zh-CN.json leaves zero unresolved {param} tokens when given values",
  property(
    gen.int(0, parameterizedKeys.length - 1),
    gen.int(0, 5),
    gen.string({ minLength: 1, maxLength: 12, charset: "alphanumeric" }),
    (idx, numVal, strVal) => {
      const [key, template] = parameterizedKeys[idx]!;
      const names = [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))];
      const params: Record<string, string | number> = {};
      for (const name of names) {
        params[name] = name === "count" || name === "hours" || name === "minutes" || name === "total" ? numVal : strVal;
      }
      for (const table of [en as Record<string, string>, zhCN as Record<string, string>]) {
        const rendered = formatMessage(table, en as Record<string, string>, key, params);
        assert.doesNotMatch(rendered, /\{\w+\}/, `unresolved placeholder in ${key}: ${rendered}`);
      }
    },
  ),
);

propTest(
  "matchLanguage always returns an available locale or 'en', and exact matches win over base-language fallbacks",
  property(
    gen.array(gen.constantFrom("en", "en-US", "en-GB", "zh-CN", "zh-TW", "zh-Hans", "ja", "fr-FR", "de"), { minLength: 0, maxLength: 6 }),
    (preferred) => {
      const available = ["en", "zh-CN"] as const;
      const picked = matchLanguage(preferred, available);
      assert.ok(picked === "en" || picked === "zh-CN");
      if (preferred[0]?.toLowerCase() === "zh-cn") assert.equal(picked, "zh-CN");
      if (preferred[0]?.toLowerCase() === "en") assert.equal(picked, "en");
    },
  ),
);
