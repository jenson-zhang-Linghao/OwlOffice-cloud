"""Use pptgen's editable slide exporter without launching its web application."""
import io
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]) / "backend"))
from image2ppt.html_direct_export import HtmlTextBlock, ParsedHtmlSlide, append_parsed_html_slide
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Pt


def fill(shape, color):
    shape.fill.solid()
    shape.fill.fore_color.rgb = RGBColor.from_string(color)


data = json.load(sys.stdin)
prs = Presentation()
dark, accent = {"blue": ("132C55", "3578EF"), "green": ("103D40", "0D9488"),
                "amber": ("492620", "DA622F")}[data["theme"]]
for index, parts in enumerate([[data["title"]], *data["pages"]]):
    blocks = [HtmlTextBlock("h1", parts[0], True)]
    blocks.extend(HtmlTextBlock("p", item) for item in parts[1:])
    append_parsed_html_slide(prs, ParsedHtmlSlide(blocks), aspect_ratio=data["ratio"])
    page = prs.slides[-1]
    fill(page.background, "FAFBFF" if index else dark)
    w, h = prs.slide_width, prs.slide_height

    def bar(x, y, width, height, color):
        rect = page.shapes.add_shape(MSO_SHAPE.RECTANGLE, int(x*w), int(y*h), int(width*w), int(height*h))
        fill(rect, color)
        rect.line.fill.background()

    def label(x, y, text, color):
        box = page.shapes.add_textbox(int(w*x), int(h*y), int(w*.48), int(h*.055))
        paragraph = box.text_frame.paragraphs[0]
        paragraph.text = text
        paragraph.font.size = Pt(11)
        paragraph.font.bold = True
        paragraph.font.color.rgb = RGBColor.from_string(color)

    content = list(page.shapes)
    bar(.06, .235 if index else .26, .09, .012, accent)
    if index:
        label(.055, .885, f"{index:02}   /   {len(data['pages']):02}", accent)
    else:
        bar(.79, .78, .21, .22, accent)
        bar(.70, .87, .08, .13, "FFFFFF")
    for n, shape in enumerate(content):
        p = shape.text_frame.paragraphs[0]
        if n == 0:
            shape.left, shape.top = int(.06*w), int((.08 if index else .345)*h)
            shape.width, shape.height = int(.88*w), int((.15 if index else .42)*h)
            size = min(26, 592 / len(p.text)) if index else min(38, 1120 / len(p.text))
            p.font.size = Pt(size)
            p.font.color.rgb = RGBColor.from_string(dark if index else "FFFFFF")
        else:
            y = .315 + (n-1)*.139
            label(.055, y, f"{n:02}", accent)
            shape.left, shape.top = int(.132*w), int(y*h)
            shape.width, shape.height = int(.81*w), int(.132*h)
            p.font.size = Pt(15)
            p.font.name = "Microsoft YaHei"

out = io.BytesIO()
prs.save(out)
sys.stdout.buffer.write(out.getvalue())
