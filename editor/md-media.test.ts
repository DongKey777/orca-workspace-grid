import { assert, test } from "orca/testing";
import { formulaBody } from "./md-media";

test("KaTeX accepts dollar and bracket math but not prices or escaped citations", () => {
  assert.equal(formulaBody("$x^2$"), "x^2");
  assert.equal(formulaBody("$$\n\\frac{1}{2}\n$$"), "\\frac{1}{2}");
  assert.equal(formulaBody("\\[x+y\\]"), "x+y");
  assert.equal(formulaBody("\\(x+y\\)"), "x+y");
  assert.equal(formulaBody("$5 + \\sqrt{3}$"), "5 + \\sqrt{3}");
  for (const raw of [
    "$5 or $",
    "$10,000 and tax$",
    "\\[1, 2\\]",
    "$$$$",
    "$\\href{javascript:a}{link}$",
    "$\\includegraphics{example}$",
    "$" + "x".repeat(8193) + "$",
  ])
    assert.equal(formulaBody(raw), undefined);
});
