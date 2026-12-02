"""Check document hierarchy and escaped labels in both export surfaces."""
from pathlib import Path
import sys
import unittest
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from render_outline import PALETTES, parse_outline, render_html, render_svg


class OutlineTests(unittest.TestCase):
    def test_mixed_hierarchy_and_literal_labels(self):
        roots = parse_outline(
            "---\nname: sample\n---\n# 研究\n- A & B\n  - <script>\n"
            "  - Z\n## Later\n1. Compare\n# Appendix\n"
        )
        self.assertEqual([node.label for node in roots], ["研究", "Appendix"])
        first, later = roots[0].children
        self.assertEqual([node.label for node in first.children], ["<script>", "Z"])
        self.assertEqual([node.label for node in later.children], ["Compare"])
        html = render_html(roots, "Scope <1>")
        self.assertNotIn("<script>", html)
        self.assertIn("Scope &lt;1&gt;", html)
        svg, _, _ = render_svg(roots, "Scope <1>")
        document = ET.fromstring(svg)
        labels = [item.text for item in document.findall("{http://www.w3.org/2000/svg}text")]
        self.assertEqual(labels, ["Scope <1>", "研究", "A & B", "<script>", "Z", "Later", "Compare", "Appendix"])

    def test_prose_is_reported_with_line_number(self):
        with self.assertRaisesRegex(ValueError, "Line 2"):
            parse_outline("- First item\nSilently dropping this would misrepresent the source.")

    def test_balanced_layout_preserves_shared_root_order_and_theme(self):
        tree = parse_outline("- Root\n  - Early\n    - Deep\n  - Later")
        svg, width, height = render_svg(tree, "Diagram", "midnight", "balanced")
        _, single_width, single_height = render_svg(tree, "Diagram")
        self.assertGreater(width, single_width)
        self.assertLess(height, single_height)
        self.assertIn(PALETTES["midnight"][0], svg)
        labels = {
            node.text: int(node.attrib["x"])
            for node in ET.fromstring(svg).findall("{http://www.w3.org/2000/svg}text")
        }
        self.assertGreater(labels["Later"], labels["Deep"])
        html = render_html(tree, "Diagram", "midnight", "balanced")
        self.assertIn("<h2>Root</h2>", html)
        self.assertIn('class="balanced"', html)


if __name__ == "__main__":
    unittest.main()
