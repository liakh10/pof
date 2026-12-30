/* A subject with "$" signs in the link stays plain text in the page's tags.   node --test site/test/share.test.mjs */
import test from "node:test"; import assert from "node:assert/strict";
import { withTags } from "../../api/share.js";
const page = '<head><title>x</title><meta property="og:title" content="x"></head><script>secret()</script>';
test("dollar patterns do not copy parts of the page into its tags", () => {
  const out = withTags(page, { origin: "https://a.b", subject: "s", title: "Certificate for $' $` $&" });
  assert.equal(out.split("<script>").length, 2);
  assert.match(out, /<title>Certificate for \$' \$` \$&amp; · Proof of Funds<\/title>/);
});
