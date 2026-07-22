from __future__ import annotations

import argparse
import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from docx import Document
from docx.enum.section import WD_SECTION_START
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import nsdecls, qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.shared import Inches, Pt, RGBColor


NAVY = "17365D"
BLUE = "2E74B5"
DARK_BLUE = "1F4D78"
LIGHT_BLUE = "E8EEF5"
PALE_BLUE = "F4F7FB"
LIGHT_GRAY = "F2F4F7"
MID_GRAY = "5F6B78"
BORDER = "C7D3E0"
GOLD = "9A6A00"
WHITE = "FFFFFF"
BLACK = "1F2328"
CONTENT_WIDTH_DXA = 9360
TABLE_INDENT_DXA = 120


def set_run_font(run, name="Calibri", size=None, color=None, bold=None, italic=None):
    run.font.name = name
    run._element.get_or_add_rPr().rFonts.set(qn("w:ascii"), name)
    run._element.get_or_add_rPr().rFonts.set(qn("w:hAnsi"), name)
    run._element.get_or_add_rPr().rFonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if color:
        run.font.color.rgb = RGBColor.from_string(color)
    if bold is not None:
        run.bold = bold
    if italic is not None:
        run.italic = italic


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_paragraph_shading(paragraph, fill):
    p_pr = paragraph._p.get_or_add_pPr()
    shd = p_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        p_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_run_shading(run, fill):
    r_pr = run._element.get_or_add_rPr()
    shd = r_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        r_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_paragraph_border(paragraph, side="left", color=BLUE, size=18, space=8):
    p_pr = paragraph._p.get_or_add_pPr()
    borders = p_pr.find(qn("w:pBdr"))
    if borders is None:
        borders = OxmlElement("w:pBdr")
        p_pr.append(borders)
    border = OxmlElement(f"w:{side}")
    border.set(qn("w:val"), "single")
    border.set(qn("w:sz"), str(size))
    border.set(qn("w:space"), str(space))
    border.set(qn("w:color"), color)
    borders.append(border)


def set_cell_margins(cell, top=80, start=120, bottom=80, end=120):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for edge, value in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{edge}"))
        if node is None:
            node = OxmlElement(f"w:{edge}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(value))
        node.set(qn("w:type"), "dxa")


def set_table_borders(table, color=BORDER, size=5):
    tbl_pr = table._tbl.tblPr
    borders = tbl_pr.find(qn("w:tblBorders"))
    if borders is None:
        borders = OxmlElement("w:tblBorders")
        tbl_pr.append(borders)
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        tag = borders.find(qn(f"w:{edge}"))
        if tag is None:
            tag = OxmlElement(f"w:{edge}")
            borders.append(tag)
        tag.set(qn("w:val"), "single")
        tag.set(qn("w:sz"), str(size))
        tag.set(qn("w:space"), "0")
        tag.set(qn("w:color"), color)


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    repeat = OxmlElement("w:tblHeader")
    repeat.set(qn("w:val"), "true")
    tr_pr.append(repeat)


def set_table_geometry(table, widths_dxa):
    if sum(widths_dxa) != CONTENT_WIDTH_DXA:
        raise ValueError(f"Table widths must total {CONTENT_WIDTH_DXA}: {widths_dxa}")
    table.autofit = False
    table.alignment = WD_TABLE_ALIGNMENT.LEFT
    tbl_pr = table._tbl.tblPr
    layout = tbl_pr.find(qn("w:tblLayout"))
    if layout is None:
        layout = OxmlElement("w:tblLayout")
        tbl_pr.append(layout)
    layout.set(qn("w:type"), "fixed")
    width = tbl_pr.find(qn("w:tblW"))
    width.set(qn("w:w"), str(CONTENT_WIDTH_DXA))
    width.set(qn("w:type"), "dxa")
    indent = tbl_pr.find(qn("w:tblInd"))
    if indent is None:
        indent = OxmlElement("w:tblInd")
        tbl_pr.append(indent)
    indent.set(qn("w:w"), str(TABLE_INDENT_DXA))
    indent.set(qn("w:type"), "dxa")
    grid = table._tbl.tblGrid
    for child in list(grid):
        grid.remove(child)
    for col_width in widths_dxa:
        grid_col = OxmlElement("w:gridCol")
        grid_col.set(qn("w:w"), str(col_width))
        grid.append(grid_col)
    for row in table.rows:
        for idx, cell in enumerate(row.cells):
            tc_pr = cell._tc.get_or_add_tcPr()
            tc_w = tc_pr.find(qn("w:tcW"))
            tc_w.set(qn("w:w"), str(widths_dxa[idx]))
            tc_w.set(qn("w:type"), "dxa")


def set_page_number(paragraph):
    paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    run = paragraph.add_run("Page ")
    set_run_font(run, size=9, color=MID_GRAY)
    fld = OxmlElement("w:fldSimple")
    fld.set(qn("w:instr"), "PAGE")
    run_node = OxmlElement("w:r")
    text_node = OxmlElement("w:t")
    text_node.text = "1"
    run_node.append(text_node)
    fld.append(run_node)
    paragraph._p.append(fld)
    run = paragraph.add_run(" of ")
    set_run_font(run, size=9, color=MID_GRAY)
    fld_total = OxmlElement("w:fldSimple")
    fld_total.set(qn("w:instr"), "NUMPAGES")
    total_run = OxmlElement("w:r")
    total_text = OxmlElement("w:t")
    total_text.text = "1"
    total_run.append(total_text)
    fld_total.append(total_run)
    paragraph._p.append(fld_total)


def add_hyperlink(paragraph, text, url=None, anchor=None, color=BLUE, underline=True):
    hyperlink = OxmlElement("w:hyperlink")
    if url:
        rel_id = paragraph.part.relate_to(url, RT.HYPERLINK, is_external=True)
        hyperlink.set(qn("r:id"), rel_id)
    if anchor:
        hyperlink.set(qn("w:anchor"), anchor)
        hyperlink.set(qn("w:history"), "1")
    run = OxmlElement("w:r")
    r_pr = OxmlElement("w:rPr")
    color_el = OxmlElement("w:color")
    color_el.set(qn("w:val"), color)
    r_pr.append(color_el)
    if underline:
        u = OxmlElement("w:u")
        u.set(qn("w:val"), "single")
        r_pr.append(u)
    fonts = OxmlElement("w:rFonts")
    fonts.set(qn("w:ascii"), "Calibri")
    fonts.set(qn("w:hAnsi"), "Calibri")
    r_pr.append(fonts)
    run.append(r_pr)
    text_el = OxmlElement("w:t")
    text_el.text = text
    run.append(text_el)
    hyperlink.append(run)
    paragraph._p.append(hyperlink)


def add_bookmark(paragraph, name, bookmark_id):
    start = OxmlElement("w:bookmarkStart")
    start.set(qn("w:id"), str(bookmark_id))
    start.set(qn("w:name"), name)
    end = OxmlElement("w:bookmarkEnd")
    end.set(qn("w:id"), str(bookmark_id))
    insert_at = 1 if paragraph._p.pPr is not None else 0
    paragraph._p.insert(insert_at, start)
    paragraph._p.append(end)


INLINE_PATTERN = re.compile(
    r"(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*|(?<!\*)\*[^*]+\*(?!\*))"
)


def add_inline(paragraph, text, base_size=11, base_color=BLACK, base_bold=False):
    cursor = 0
    for match in INLINE_PATTERN.finditer(text):
        if match.start() > cursor:
            run = paragraph.add_run(text[cursor:match.start()])
            set_run_font(run, size=base_size, color=base_color, bold=base_bold)
        token = match.group(0)
        link = re.fullmatch(r"\[([^\]]+)\]\(([^)]+)\)", token)
        if link:
            add_hyperlink(paragraph, link.group(1), url=link.group(2))
        elif token.startswith("`"):
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, name="Consolas", size=max(base_size - 0.5, 8), color=DARK_BLUE)
        elif token.startswith("**"):
            run = paragraph.add_run(token[2:-2])
            set_run_font(run, size=base_size, color=base_color, bold=True)
        else:
            run = paragraph.add_run(token[1:-1])
            set_run_font(run, size=base_size, color=base_color, italic=True)
        cursor = match.end()
    if cursor < len(text):
        run = paragraph.add_run(text[cursor:])
        set_run_font(run, size=base_size, color=base_color, bold=base_bold)


def configure_styles(doc):
    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = "Calibri"
    normal._element.rPr.rFonts.set(qn("w:ascii"), "Calibri")
    normal._element.rPr.rFonts.set(qn("w:hAnsi"), "Calibri")
    normal.font.size = Pt(11)
    normal.font.color.rgb = RGBColor.from_string(BLACK)
    normal.paragraph_format.space_before = Pt(0)
    normal.paragraph_format.space_after = Pt(6)
    normal.paragraph_format.line_spacing = 1.25
    normal.paragraph_format.widow_control = True

    heading_specs = {
        "Heading 1": (16, BLUE, 18, 10),
        "Heading 2": (13, BLUE, 14, 7),
        "Heading 3": (12, DARK_BLUE, 10, 5),
    }
    for style_name, (size, color, before, after) in heading_specs.items():
        style = styles[style_name]
        style.font.name = "Calibri"
        style._element.rPr.rFonts.set(qn("w:ascii"), "Calibri")
        style._element.rPr.rFonts.set(qn("w:hAnsi"), "Calibri")
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.font.bold = True
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.line_spacing = 1.0
        style.paragraph_format.keep_with_next = True
        style.paragraph_format.widow_control = True
    styles["Heading 1"].paragraph_format.page_break_before = True

    for list_style_name in ("List Bullet", "List Number"):
        style = styles[list_style_name]
        style.font.name = "Calibri"
        style.font.size = Pt(11)
        style.paragraph_format.left_indent = Inches(0.375)
        style.paragraph_format.first_line_indent = Inches(-0.188)
        style.paragraph_format.space_after = Pt(4)
        style.paragraph_format.line_spacing = 1.25

    custom = {
        "Code Block": ("Consolas", 8.3, BLACK, 0, 0, 1.0),
        "Code Label": ("Calibri", 8, BLUE, 5, 2, 1.0),
        "TOC Entry": ("Calibri", 9.5, BLACK, 0, 2, 1.0),
        "Caption Manual": ("Calibri", 9, MID_GRAY, 3, 8, 1.0),
        "Checklist Manual": ("Calibri", 10.5, BLACK, 0, 3, 1.15),
    }
    for name, (font, size, color, before, after, spacing) in custom.items():
        if name not in styles:
            style = styles.add_style(name, 1)
        else:
            style = styles[name]
        style.font.name = font
        style._element.rPr.rFonts.set(qn("w:ascii"), font)
        style._element.rPr.rFonts.set(qn("w:hAnsi"), font)
        style.font.size = Pt(size)
        style.font.color.rgb = RGBColor.from_string(color)
        style.paragraph_format.space_before = Pt(before)
        style.paragraph_format.space_after = Pt(after)
        style.paragraph_format.line_spacing = spacing
        style.paragraph_format.widow_control = True


def next_abstract_id(numbering):
    ids = [int(node.get(qn("w:abstractNumId"))) for node in numbering.findall(qn("w:abstractNum"))]
    return max(ids, default=-1) + 1


def next_num_id(numbering):
    ids = [int(node.get(qn("w:numId"))) for node in numbering.findall(qn("w:num"))]
    return max(ids, default=0) + 1


def create_abstract_numbering(doc, ordered=False):
    numbering = doc.part.numbering_part.element
    abstract_id = next_abstract_id(numbering)
    abstract = OxmlElement("w:abstractNum")
    abstract.set(qn("w:abstractNumId"), str(abstract_id))
    multi = OxmlElement("w:multiLevelType")
    multi.set(qn("w:val"), "multilevel")
    abstract.append(multi)
    bullets = ["•", "◦", "▪"]
    for level in range(3):
        lvl = OxmlElement("w:lvl")
        lvl.set(qn("w:ilvl"), str(level))
        start = OxmlElement("w:start")
        start.set(qn("w:val"), "1")
        lvl.append(start)
        num_fmt = OxmlElement("w:numFmt")
        num_fmt.set(qn("w:val"), "decimal" if ordered else "bullet")
        lvl.append(num_fmt)
        lvl_text = OxmlElement("w:lvlText")
        lvl_text.set(qn("w:val"), f"%{level + 1}." if ordered else bullets[level])
        lvl.append(lvl_text)
        jc = OxmlElement("w:lvlJc")
        jc.set(qn("w:val"), "left")
        lvl.append(jc)
        p_pr = OxmlElement("w:pPr")
        tabs = OxmlElement("w:tabs")
        tab = OxmlElement("w:tab")
        tab.set(qn("w:val"), "num")
        tab.set(qn("w:pos"), str(540 + level * 360))
        tabs.append(tab)
        p_pr.append(tabs)
        ind = OxmlElement("w:ind")
        ind.set(qn("w:left"), str(540 + level * 360))
        ind.set(qn("w:hanging"), "270")
        p_pr.append(ind)
        spacing = OxmlElement("w:spacing")
        spacing.set(qn("w:after"), "80")
        spacing.set(qn("w:line"), "300")
        spacing.set(qn("w:lineRule"), "auto")
        p_pr.append(spacing)
        lvl.append(p_pr)
        r_pr = OxmlElement("w:rPr")
        fonts = OxmlElement("w:rFonts")
        fonts.set(qn("w:ascii"), "Calibri")
        fonts.set(qn("w:hAnsi"), "Calibri")
        r_pr.append(fonts)
        lvl.append(r_pr)
        abstract.append(lvl)
    numbering.append(abstract)
    return abstract_id


def create_num_instance(doc, abstract_id):
    numbering = doc.part.numbering_part.element
    num_id = next_num_id(numbering)
    num = OxmlElement("w:num")
    num.set(qn("w:numId"), str(num_id))
    abstract_ref = OxmlElement("w:abstractNumId")
    abstract_ref.set(qn("w:val"), str(abstract_id))
    num.append(abstract_ref)
    numbering.append(num)
    return num_id


def apply_numbering(paragraph, num_id, level=0):
    p_pr = paragraph._p.get_or_add_pPr()
    num_pr = p_pr.find(qn("w:numPr"))
    if num_pr is None:
        num_pr = OxmlElement("w:numPr")
        p_pr.append(num_pr)
    ilvl = OxmlElement("w:ilvl")
    ilvl.set(qn("w:val"), str(min(level, 2)))
    num_id_el = OxmlElement("w:numId")
    num_id_el.set(qn("w:val"), str(num_id))
    num_pr.append(ilvl)
    num_pr.append(num_id_el)


def split_table_row(line):
    return [part.strip() for part in line.strip().strip("|").split("|")]


def table_widths(headers):
    cols = len(headers)
    if cols == 2:
        first_len = len(headers[0])
        return [2700, 6660] if first_len < 22 else [3900, 5460]
    if cols == 3:
        return [2150, 3400, 3810]
    if cols == 4:
        return [1900, 2480, 2480, 2500]
    if cols == 5:
        return [2400, 1740, 1740, 1740, 1740]
    base = CONTENT_WIDTH_DXA // cols
    widths = [base] * cols
    widths[-1] += CONTENT_WIDTH_DXA - sum(widths)
    return widths


def add_markdown_table(doc, rows):
    headers = rows[0]
    data = rows[2:]
    widths = table_widths(headers)
    table = doc.add_table(rows=1, cols=len(headers))
    set_table_geometry(table, widths)
    set_table_borders(table)
    set_repeat_table_header(table.rows[0])
    for col, value in enumerate(headers):
        cell = table.rows[0].cells[col]
        set_cell_shading(cell, LIGHT_BLUE)
        set_cell_margins(cell)
        cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
        p = cell.paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.05
        add_inline(p, value, base_size=8.6, base_color=NAVY, base_bold=True)
    for row_values in data:
        if len(row_values) != len(headers):
            row_values = (row_values + [""] * len(headers))[: len(headers)]
        cells = table.add_row().cells
        for col, value in enumerate(row_values):
            cell = cells[col]
            set_cell_margins(cell)
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.05
            add_inline(p, value, base_size=8.5)
    set_table_geometry(table, widths)
    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(2)


def make_architecture_diagram(path):
    width, height = 1800, 1100
    image = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(image)
    regular_path = Path(r"C:\Windows\Fonts\segoeui.ttf")
    bold_path = Path(r"C:\Windows\Fonts\segoeuib.ttf")
    font = ImageFont.truetype(str(regular_path), 27)
    small = ImageFont.truetype(str(regular_path), 22)
    bold = ImageFont.truetype(str(bold_path), 29)
    lane_font = ImageFont.truetype(str(bold_path), 25)

    def pil_color(value):
        return f"#{value}" if re.fullmatch(r"[0-9A-Fa-f]{6}", value) else value

    def box(x, y, w, h, title, detail, fill, outline=BLUE):
        draw.rounded_rectangle((x, y, x + w, y + h), radius=18, fill=pil_color(fill), outline=pil_color(outline), width=4)
        draw.text((x + 18, y + 16), title, font=bold, fill=pil_color(NAVY))
        detail_lines = detail.split("\n")
        for idx, line in enumerate(detail_lines):
            draw.text((x + 18, y + 58 + idx * 30), line, font=small, fill=pil_color(BLACK))

    def arrow(x1, y1, x2, y2, label="", dotted=False):
        if dotted:
            segments = 12
            for i in range(segments):
                if i % 2 == 0:
                    sx = x1 + (x2 - x1) * i / segments
                    sy = y1 + (y2 - y1) * i / segments
                    ex = x1 + (x2 - x1) * (i + 1) / segments
                    ey = y1 + (y2 - y1) * (i + 1) / segments
                    draw.line((sx, sy, ex, ey), fill=pil_color(MID_GRAY), width=4)
        else:
            draw.line((x1, y1, x2, y2), fill=pil_color(BLUE), width=5)
        import math
        angle = math.atan2(y2 - y1, x2 - x1)
        length = 18
        for offset in (2.55, -2.55):
            draw.line((x2, y2, x2 + length * math.cos(angle + offset), y2 + length * math.sin(angle + offset)), fill=pil_color(BLUE if not dotted else MID_GRAY), width=5)
        if label:
            tx = (x1 + x2) / 2
            ty = (y1 + y2) / 2 - 28
            bbox = draw.textbbox((tx, ty), label, font=small)
            draw.rectangle((bbox[0] - 6, bbox[1] - 3, bbox[2] + 6, bbox[3] + 3), fill="white")
            draw.text((tx, ty), label, font=small, fill=pil_color(MID_GRAY), anchor="mm")

    draw.rounded_rectangle((35, 45, 1765, 440), radius=24, fill=pil_color("F8FAFC"), outline=pil_color(BORDER), width=3)
    draw.text((65, 65), "CI/CD delivery lane", font=lane_font, fill=pil_color(BLUE))
    box(75, 135, 275, 185, "Developer", "Git + PowerShell\nPull request", "EEF5FF")
    box(430, 135, 275, 185, "GitHub", "Source + reviews\nWebhook events", "EEF5FF")
    box(785, 135, 295, 185, "Jenkins", "Build, test, scan\nApprove + deploy", "FFF6DF", outline=GOLD)
    box(1160, 105, 270, 145, "Nexus", "npm + candidate\nartifacts", "F5F2FF", outline="7057A8")
    box(1160, 275, 270, 135, "Amazon ECR", "Signed immutable\nimage digest", "F5F2FF", outline="7057A8")
    box(1500, 190, 220, 145, "IaC", "Terraform\nAnsible + Helm", "EDF8F0", outline="3C8C55")
    arrow(350, 300, 430, 300, "push")
    arrow(705, 300, 785, 300, "webhook")
    arrow(1080, 230, 1160, 230, "publish")
    arrow(1080, 385, 1160, 395, "sign")
    arrow(1430, 385, 1500, 315, "deploy")

    draw.rounded_rectangle((35, 490, 1765, 1050), radius=24, fill=pil_color("FBFCFE"), outline=pil_color(BORDER), width=3)
    draw.text((65, 510), "AWS runtime lane", font=lane_font, fill=pil_color(BLUE))
    box(75, 610, 230, 165, "Browser", "HTTPS request", "EEF5FF")
    box(370, 585, 300, 215, "Edge", "Route 53\nCloudFront + WAF\nACM TLS", "EEF5FF")
    box(745, 610, 230, 165, "ALB", "Public ingress\nhealth checks", "EEF5FF")
    box(1050, 570, 335, 245, "Amazon EKS", "Ingress controller\nService + pods\nHPA, PDB, policy", "EDF8F0", outline="3C8C55")
    box(1480, 550, 240, 155, "Amazon RDS", "Private PostgreSQL\nMulti-AZ + backup", "FFF0F0", outline="B45151")
    box(1480, 745, 240, 145, "Secrets", "Secrets Manager\nworkload identity", "FFF0F0", outline="B45151")
    box(1050, 865, 335, 145, "Observability", "CloudWatch + metrics\nlogs, alerts, SLOs", "F5F2FF", outline="7057A8")
    arrow(305, 750, 370, 750)
    arrow(670, 750, 745, 750)
    arrow(975, 750, 1050, 750)
    arrow(1385, 640, 1480, 625, "SQL")
    arrow(1385, 745, 1480, 805, "secret", dotted=True)
    arrow(1215, 815, 1215, 865, "logs", dotted=True)

    image.save(path, dpi=(200, 200))


def make_instruction_visual(path, title, subtitle, steps, accent=BLUE, terminal_lines=None):
    """Create an original training visual; it is an interface map, not a copied screenshot."""
    width, height = 1800, 920
    canvas = Image.new("RGB", (width, height), "white")
    draw = ImageDraw.Draw(canvas)
    regular_path = Path(r"C:\Windows\Fonts\segoeui.ttf")
    bold_path = Path(r"C:\Windows\Fonts\segoeuib.ttf")
    mono_path = Path(r"C:\Windows\Fonts\consola.ttf")
    title_font = ImageFont.truetype(str(bold_path), 45)
    subtitle_font = ImageFont.truetype(str(regular_path), 25)
    step_font = ImageFont.truetype(str(bold_path), 25)
    detail_font = ImageFont.truetype(str(regular_path), 21)
    mono_font = ImageFont.truetype(str(mono_path), 21)

    def color(value):
        return f"#{value}" if re.fullmatch(r"[0-9A-Fa-f]{6}", value) else value

    draw.rounded_rectangle((25, 25, width - 25, height - 25), radius=26, fill="#F8FAFC", outline=color(BORDER), width=3)
    draw.rectangle((25, 25, width - 25, 150), fill=color(NAVY))
    draw.text((70, 52), title, font=title_font, fill="white")
    draw.text((70, 170), subtitle, font=subtitle_font, fill=color(MID_GRAY))

    if terminal_lines:
        x1, y1, x2, y2 = 70, 235, 1730, 835
        draw.rounded_rectangle((x1, y1, x2, y2), radius=18, fill="#101820", outline=color(accent), width=4)
        draw.rectangle((x1, y1, x2, y1 + 55), fill="#263746")
        draw.ellipse((x1 + 20, y1 + 17, x1 + 40, y1 + 37), fill="#FF6B6B")
        draw.ellipse((x1 + 52, y1 + 17, x1 + 72, y1 + 37), fill="#FFD166")
        draw.ellipse((x1 + 84, y1 + 17, x1 + 104, y1 + 37), fill="#7BD88F")
        draw.text((x1 + 130, y1 + 13), "PowerShell — illustrative training panel", font=detail_font, fill="#D9E2EC")
        for index, line in enumerate(terminal_lines):
            draw.text((x1 + 30, y1 + 85 + index * 48), line, font=mono_font, fill="#E6F1FF")
        draw.text((70, 860), "Original instructional visual. Commands and labels may vary by installed version.", font=detail_font, fill=color(MID_GRAY))
        canvas.save(path, dpi=(200, 200))
        return

    count = len(steps)
    gap = 28
    total_width = 1660
    card_width = int((total_width - gap * (count - 1)) / count)
    card_height = 455
    start_x = 70
    y = 280
    for index, (label, detail) in enumerate(steps, start=1):
        x = start_x + (index - 1) * (card_width + gap)
        draw.rounded_rectangle((x, y, x + card_width, y + card_height), radius=22, fill="white", outline=color(accent), width=4)
        draw.ellipse((x + 22, y + 22, x + 78, y + 78), fill=color(accent))
        draw.text((x + 50, y + 50), str(index), font=step_font, fill="white", anchor="mm")
        draw.text((x + 94, y + 25), label, font=step_font, fill=color(NAVY))
        wrapped = []
        for paragraph in detail.split("\n"):
            words = paragraph.split()
            current = ""
            for word in words:
                candidate = (current + " " + word).strip()
                if draw.textlength(candidate, font=detail_font) > card_width - 44 and current:
                    wrapped.append(current)
                    current = word
                else:
                    current = candidate
            if current:
                wrapped.append(current)
        for line_index, line in enumerate(wrapped[:10]):
            draw.text((x + 22, y + 110 + line_index * 34), line, font=detail_font, fill=color(BLACK))
        if index < count:
            arrow_y = y + card_height // 2
            draw.line((x + card_width + 5, arrow_y, x + card_width + gap - 5, arrow_y), fill=color(accent), width=6)
            draw.polygon(
                (
                    (x + card_width + gap - 5, arrow_y),
                    (x + card_width + gap - 18, arrow_y - 10),
                    (x + card_width + gap - 18, arrow_y + 10),
                ),
                fill=color(accent),
            )
    draw.text((70, 790), "Illustrative interface map — labels can vary slightly by product and plugin version.", font=detail_font, fill=color(MID_GRAY))
    canvas.save(path, dpi=(200, 200))


def make_lab_visuals(asset_dir):
    asset_dir.mkdir(parents=True, exist_ok=True)
    specifications = {
        "Lab 5: protect branches with GitHub rules": (
            "git-branch-rules.png",
            "GitHub branch protection",
            "A review gate prevents direct or unverified changes",
            [("Settings", "Open the repository's Settings page."), ("Branches", "Choose Code and automation, then Branches or Rulesets."), ("Require PR", "Require reviewers, status checks, and resolved conversations."), ("Verify", "Attempt a controlled direct push and confirm it is blocked.")],
            "2E74B5",
        ),
        "Lab 8: install the required Jenkins plugins click by click": (
            "jenkins-plugins.png",
            "Jenkins plugin installation path",
            "Install the minimum reviewed plugin set, then verify it",
            [("Dashboard", "Select Manage Jenkins."), ("Plugins", "Open Available plugins and search one name at a time."), ("Install", "Review dependencies, install, and restart only when requested."), ("Verify", "Use Installed plugins and record versions for production.")],
            "9A6A00",
        ),
        "Lab 13: create the Multibranch Pipeline click by click": (
            "jenkins-multibranch.png",
            "Multibranch Pipeline configuration",
            "One parent project discovers branch and pull-request jobs",
            [("New Item", "Choose Multibranch Pipeline and enter a stable project name."), ("Branch Source", "Select GitHub, repository, and a read credential."), ("Behaviors", "Discover branches and trusted pull requests containing Jenkinsfile."), ("Scan", "Save, read the indexing log, and confirm child jobs appear.")],
            "2E74B5",
        ),
        "Lab 14: create and verify the GitHub webhook": (
            "github-webhook.png",
            "GitHub webhook to Jenkins",
            "An authenticated event starts discovery; Jenkins fetches the commit",
            [("Payload URL", "Use HTTPS and /github-webhook/ with the trailing slash."), ("Events", "Select push and pull request; keep SSL verification enabled."), ("Delivery", "Inspect Recent deliveries for request, response, and status."), ("Build", "Confirm Jenkins indexes the branch and builds the exact commit.")],
            "7057A8",
        ),
        "Lab 16: add a Nexus username and password": (
            "jenkins-credentials.png",
            "Jenkins credential field map",
            "The Jenkinsfile references a stable ID, never the secret value",
            [("Credential store", "Manage Jenkins > Credentials > System > Global credentials."), ("Kind", "Choose Username with password and Global scope."), ("ID", "Enter nexus-publisher exactly; add an ownership description."), ("Bind", "Use withCredentials only around the publish command.")],
            "B45151",
        ),
        "Lab 20: start Nexus Repository with persistent storage": (
            "nexus-topology.png",
            "Nexus repository topology",
            "Proxy caches public packages; hosted stores private output; group gives one read URL",
            [("Proxy", "npm-proxy caches registry.npmjs.org."), ("Hosted", "npm-hosted, app-releases, and docker-candidates accept controlled publishing."), ("Group", "npm-group combines hosted and proxy for developers and CI."), ("Runtime", "Signed production images move to ECR by immutable digest.")],
            "7057A8",
        ),
        "Lab 26: prepare a real local Docker development stack": (
            "docker-development.png",
            "Docker development data flow",
            "Bind mounts serve editable source; named volumes preserve generated data",
            [("Host source", "Windows editor changes files in the repository bind mount."), ("API service", "Node runs in a Linux container and resolves database by service name."), ("Volumes", "node_modules and PostgreSQL data live in Docker-managed volumes."), ("Production", "Kubernetes and RDS replace development mounts and local database ports.")],
            "3C8C55",
        ),
        "Lab 27: start, inspect, and stop development safely": (
            "powershell-docker-lab.png",
            "PowerShell Docker development loop",
            "Validate first, observe health, and remove volumes only intentionally",
            [],
            "2E74B5",
            [
                "PS> docker compose --env-file .env -f app/compose.dev.yaml config",
                "PS> docker compose --env-file .env -f app/compose.dev.yaml up -d",
                "[+] database  Healthy     [+] api  Running",
                "PS> docker compose --env-file .env -f app/compose.dev.yaml ps",
                "PS> Invoke-WebRequest http://localhost:3000/health",
                "StatusCode : 200",
                "PS> docker compose --env-file .env -f app/compose.dev.yaml down",
                "# Add --volumes only when local data deletion is intended.",
            ],
        ),
        "Lab 32: calculate a dynamic immutable application version": (
            "version-flow.png",
            "Dynamic application version",
            "Readable CI tags lead to one immutable deployment digest",
            [("Base SemVer", "Read 1.4.2 from package.json without editing Git."), ("Build identity", "Add safe branch, Jenkins build number, and short commit."), ("Registry tag", "Publish 1.4.2-develop.152-a1b2c3d4 once."), ("Digest", "Capture sha256 and promote exactly those bytes.")],
            "9A6A00",
        ),
        "Lab 34: configure the Shared Library in Jenkins": (
            "shared-library.png",
            "Jenkins Shared Library flow",
            "Reusable Groovy is versioned, reviewed, pinned, and retrieved before Pipeline compilation",
            [("Library repo", "vars, src, resources, tests, and signed release tag."), ("Jenkins System", "Add Global Trusted Pipeline Library with Modern SCM."), ("Application", "Load @Library('company-ci@v1.2.0') and call nodeCi."), ("Governance", "Restrict merge access because trusted code can control Jenkins.")],
            "B45151",
        ),
        "Lab 36: run and diagnose the complete CI path": (
            "pipeline-stages.png",
            "Complete CI evidence chain",
            "The first failing stage stops unsafe downstream actions",
            [("Checkout + version", "Identify exact commit and unique build version."), ("Test + scan", "Install lock file; lint, unit, integration, secret, SAST, IaC, and image checks."), ("Publish", "Nexus stores evidence and candidate; ECR returns digest; Cosign signs it."), ("Deploy dev", "Helm deploys the digest, waits for rollout, and runs smoke tests.")],
            "2E74B5",
        ),
    }

    visual_map = {}
    for heading, spec in specifications.items():
        filename, title, subtitle, steps, accent, *optional = spec
        terminal_lines = optional[0] if optional else None
        path = asset_dir / filename
        make_instruction_visual(path, title, subtitle, steps, accent=accent, terminal_lines=terminal_lines)
        visual_map[heading] = (path, f"{title}. {subtitle}")
    return visual_map


def add_cover(doc, introduction, learning_boundary):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(78)
    p.paragraph_format.space_after = Pt(18)
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run("DEVOPS BOOTCAMP | MODULE 08")
    set_run_font(run, size=10, color=GOLD, bold=True)

    title = doc.add_paragraph()
    title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    title.paragraph_format.space_after = Pt(10)
    run = title.add_run("Complete CI/CD, IaC, and\nModern DevOps Procedure Manual")
    set_run_font(run, size=29, color=NAVY, bold=True)

    subtitle = doc.add_paragraph()
    subtitle.alignment = WD_ALIGN_PARAGRAPH.CENTER
    subtitle.paragraph_format.space_after = Pt(20)
    run = subtitle.add_run("Hands-on, click-by-click, beginner-friendly production guide")
    set_run_font(run, size=14, color=DARK_BLUE, italic=True)

    stack = doc.add_paragraph()
    stack.alignment = WD_ALIGN_PARAGRAPH.CENTER
    stack.paragraph_format.space_after = Pt(8)
    run = stack.add_run("Jenkins | GitHub | Nexus | Terraform | Ansible\nDocker | Kubernetes | Amazon Web Services")
    set_run_font(run, size=11, color=MID_GRAY, bold=True)

    overview = doc.add_paragraph()
    overview.alignment = WD_ALIGN_PARAGRAPH.CENTER
    overview.paragraph_format.left_indent = Inches(0.45)
    overview.paragraph_format.right_indent = Inches(0.45)
    overview.paragraph_format.space_before = Pt(14)
    overview.paragraph_format.space_after = Pt(8)
    run = overview.add_run(introduction)
    set_run_font(run, size=9.5, color=MID_GRAY)

    meta = doc.add_paragraph()
    meta.alignment = WD_ALIGN_PARAGRAPH.CENTER
    meta.paragraph_format.space_before = Pt(10)
    meta.paragraph_format.space_after = Pt(30)
    run = meta.add_run("Training reference | Hands-On Edition 2.0 | July 2026")
    set_run_font(run, size=10, color=MID_GRAY)

    note = doc.add_paragraph()
    note.paragraph_format.left_indent = Inches(0.35)
    note.paragraph_format.right_indent = Inches(0.35)
    note.paragraph_format.space_before = Pt(8)
    note.paragraph_format.space_after = Pt(0)
    set_paragraph_shading(note, PALE_BLUE)
    set_paragraph_border(note, side="left", color=BLUE, size=20, space=9)
    add_inline(note, learning_boundary, base_size=9.5, base_color=NAVY)
    note.paragraph_format.keep_together = True
    doc.add_page_break()


def add_toc(doc, headings):
    title = doc.add_paragraph()
    title.paragraph_format.space_before = Pt(4)
    title.paragraph_format.space_after = Pt(6)
    run = title.add_run("Contents")
    set_run_font(run, size=22, color=NAVY, bold=True)

    intro = doc.add_paragraph()
    intro.paragraph_format.space_after = Pt(10)
    run = intro.add_run("Use this overview or Microsoft Word's Navigation pane to move through the manual.")
    set_run_font(run, size=9.5, color=MID_GRAY, italic=True)

    for idx, (text, anchor) in enumerate(headings, start=1):
        p = doc.add_paragraph(style="TOC Entry")
        if text.startswith("Official references"):
            p.paragraph_format.space_before = Pt(5)
        run = p.add_run(text)
        set_run_font(run, size=9.5, color=BLUE)


def add_code_block(doc, language, code_lines):
    label = doc.add_paragraph(style="Code Label")
    label.paragraph_format.keep_with_next = True
    run = label.add_run((language or "CODE").upper())
    set_run_font(run, size=8, color=BLUE, bold=True)
    for idx, code_line in enumerate(code_lines):
        p = doc.add_paragraph(style="Code Block")
        p.paragraph_format.left_indent = Inches(0.12)
        p.paragraph_format.right_indent = Inches(0.12)
        p.paragraph_format.keep_together = True
        set_paragraph_shading(p, LIGHT_GRAY)
        if idx == 0:
            set_paragraph_border(p, side="top", color=BORDER, size=5, space=2)
        if idx == len(code_lines) - 1:
            set_paragraph_border(p, side="bottom", color=BORDER, size=5, space=2)
            p.paragraph_format.space_after = Pt(7)
        run = p.add_run(code_line if code_line else " ")
        set_run_font(run, name="Consolas", size=8.3, color=BLACK)


def add_picture_with_alt(doc, image_path, alt_text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.keep_together = True
    run = p.add_run()
    inline = run.add_picture(str(image_path), width=Inches(6.35))
    doc_pr = inline._inline.docPr
    doc_pr.set("descr", alt_text)
    caption = doc.add_paragraph(style="Caption Manual")
    caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
    caption.paragraph_format.keep_with_next = True
    run = caption.add_run("Figure 1. CI/CD delivery and AWS runtime architecture")
    set_run_font(run, size=9, color=MID_GRAY, italic=True)
    note = doc.add_paragraph()
    note.alignment = WD_ALIGN_PARAGRAPH.CENTER
    note.paragraph_format.space_after = Pt(8)
    run = note.add_run("Solid arrows show delivery or application traffic; dotted arrows show managed integrations.")
    set_run_font(run, size=8.5, color=MID_GRAY)


def add_lab_picture(doc, image_path, alt_text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.keep_together = True
    run = p.add_run()
    inline = run.add_picture(str(image_path), width=Inches(6.35))
    inline._inline.docPr.set("descr", alt_text)
    caption = doc.add_paragraph(style="Caption Manual")
    caption.alignment = WD_ALIGN_PARAGRAPH.CENTER
    caption.paragraph_format.keep_with_next = True
    run = caption.add_run("Original instructional visual — interface labels may vary by installed version")
    set_run_font(run, size=9, color=MID_GRAY, italic=True)


def extract_headings(lines):
    result = []
    for line in lines:
        if line.startswith("## "):
            text = line[3:].strip()
            anchor = "section_" + re.sub(r"[^A-Za-z0-9]+", "_", text).strip("_")[:36]
            result.append((text, anchor))
    return result


def add_document_body(doc, lines, diagram_path, heading_map, visual_map):
    bullet_abstract = create_abstract_numbering(doc, ordered=False)
    ordered_abstract = create_abstract_numbering(doc, ordered=True)
    bullet_num_id = create_num_instance(doc, bullet_abstract)
    current_ordered_num_id = None
    ordered_block_active = False
    i = 0

    while i < len(lines):
        line = lines[i]
        stripped = line.strip()
        if i == 0 and line.startswith("# "):
            i += 1
            continue
        if stripped.startswith("> "):
            i += 1
            continue
        if not stripped:
            ordered_block_active = False
            i += 1
            continue

        if stripped.startswith("```"):
            language = stripped[3:].strip()
            code_lines = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code_lines.append(lines[i])
                i += 1
            if language == "mermaid":
                add_picture_with_alt(
                    doc,
                    diagram_path,
                    "Architecture diagram showing developer and GitHub events entering Jenkins, artifacts moving to Nexus and ECR, infrastructure automation deploying into AWS, and browser traffic flowing through Route 53, CloudFront, WAF, ALB, EKS, RDS, Secrets Manager, and observability services.",
                )
            else:
                add_code_block(doc, language, code_lines)
            i += 1
            continue

        if line.startswith("## "):
            text = line[3:].strip()
            p = doc.add_paragraph(style="Heading 1")
            add_inline(p, text, base_size=16, base_color=BLUE, base_bold=True)
            i += 1
            continue
        if line.startswith("### "):
            text = line[4:].strip()
            p = doc.add_paragraph(style="Heading 2")
            add_inline(p, text, base_size=13, base_color=BLUE, base_bold=True)
            if text in visual_map:
                image_path, alt_text = visual_map[text]
                add_lab_picture(doc, image_path, alt_text)
            i += 1
            continue
        if line.startswith("#### "):
            text = line[5:].strip()
            p = doc.add_paragraph(style="Heading 3")
            add_inline(p, text, base_size=12, base_color=DARK_BLUE, base_bold=True)
            i += 1
            continue

        if line.lstrip().startswith("|") and i + 1 < len(lines) and re.match(r"^\s*\|?\s*:?-+", lines[i + 1]):
            table_rows = [split_table_row(line), split_table_row(lines[i + 1])]
            i += 2
            while i < len(lines) and lines[i].lstrip().startswith("|"):
                table_rows.append(split_table_row(lines[i]))
                i += 1
            add_markdown_table(doc, table_rows)
            continue

        checklist = re.match(r"^(\s*)- \[([ xX])\]\s+(.*)$", line)
        if checklist:
            level = min(len(checklist.group(1)) // 2, 2)
            p = doc.add_paragraph(style="Checklist Manual")
            p.paragraph_format.left_indent = Inches(0.25 + level * 0.25)
            p.paragraph_format.first_line_indent = Inches(-0.2)
            mark = "☑" if checklist.group(2).lower() == "x" else "☐"
            run = p.add_run(mark + " ")
            set_run_font(run, name="Segoe UI Symbol", size=10.5, color=BLUE)
            add_inline(p, checklist.group(3), base_size=10.5)
            i += 1
            continue

        bullet = re.match(r"^(\s*)-\s+(.*)$", line)
        if bullet:
            level = min(len(bullet.group(1)) // 2, 2)
            p = doc.add_paragraph(style="List Bullet")
            apply_numbering(p, bullet_num_id, level)
            add_inline(p, bullet.group(2))
            i += 1
            continue

        ordered = re.match(r"^(\s*)\d+\.\s+(.*)$", line)
        if ordered:
            if not ordered_block_active:
                current_ordered_num_id = create_num_instance(doc, ordered_abstract)
                ordered_block_active = True
            level = min(len(ordered.group(1)) // 2, 2)
            p = doc.add_paragraph(style="List Number")
            apply_numbering(p, current_ordered_num_id, level)
            add_inline(p, ordered.group(2))
            i += 1
            continue

        paragraph_lines = [stripped]
        i += 1
        while i < len(lines):
            candidate = lines[i]
            c = candidate.strip()
            if not c or c.startswith("#") or c.startswith("```") or c.startswith(">"):
                break
            if re.match(r"^\s*-\s+", candidate) or re.match(r"^\s*\d+\.\s+", candidate):
                break
            if candidate.lstrip().startswith("|"):
                break
            paragraph_lines.append(c)
            i += 1
        p = doc.add_paragraph()
        add_inline(p, " ".join(paragraph_lines))


def audit_document(doc, expected_headings):
    section = doc.sections[0]
    assert round(section.page_width.inches, 2) == 8.5
    assert round(section.page_height.inches, 2) == 11.0
    for margin in (section.top_margin, section.right_margin, section.bottom_margin, section.left_margin):
        assert round(margin.inches, 2) == 1.0
    heading_1_count = sum(1 for p in doc.paragraphs if p.style.name == "Heading 1")
    assert heading_1_count == len(expected_headings), (heading_1_count, len(expected_headings))
    for table in doc.tables:
        tbl_pr = table._tbl.tblPr
        tbl_w = tbl_pr.find(qn("w:tblW"))
        assert tbl_w is not None and int(tbl_w.get(qn("w:w"))) == CONTENT_WIDTH_DXA
        grid_total = sum(int(col.get(qn("w:w"))) for col in table._tbl.tblGrid)
        assert grid_total == CONTENT_WIDTH_DXA
    return heading_1_count, len(doc.tables)


def build(source_path, output_path, diagram_path):
    lines = source_path.read_text(encoding="utf-8").splitlines()
    introduction = next(line for line in lines[1:] if line.strip() and not line.startswith(">"))
    learning_boundary = next(
        re.sub(r"^>\s*", "", line).replace("**", "")
        for line in lines
        if line.startswith("> ")
    )
    headings = extract_headings(lines)
    heading_map = {text: anchor for text, anchor in headings}

    make_architecture_diagram(diagram_path)
    visual_map = make_lab_visuals(diagram_path.parent / "manual-visuals")
    doc = Document()
    section = doc.sections[0]
    section.start_type = WD_SECTION_START.NEW_PAGE
    section.page_width = Inches(8.5)
    section.page_height = Inches(11)
    section.top_margin = Inches(1)
    section.right_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.header_distance = Inches(0.492)
    section.footer_distance = Inches(0.492)
    section.different_first_page_header_footer = True

    configure_styles(doc)
    doc.core_properties.title = "Complete CI/CD, IaC, and Modern DevOps Procedure Manual"
    doc.core_properties.subject = "Jenkins, GitHub, Nexus, Terraform, Ansible, Docker, Kubernetes, and AWS"
    doc.core_properties.author = "DevOps Bootcamp"
    doc.core_properties.keywords = "CI/CD, Jenkins, Terraform, Ansible, Docker, Kubernetes, AWS, Nexus"

    header = section.header.paragraphs[0]
    header.alignment = WD_ALIGN_PARAGRAPH.LEFT
    run = header.add_run("DEVOPS BOOTCAMP  |  COMPLETE DELIVERY MANUAL")
    set_run_font(run, size=8.5, color=MID_GRAY, bold=True)
    footer = section.footer.paragraphs[0]
    set_page_number(footer)

    add_cover(doc, introduction, learning_boundary)
    add_toc(doc, headings)
    first_section = next(index for index, line in enumerate(lines) if line.startswith("## "))
    add_document_body(doc, lines[first_section:], diagram_path, heading_map, visual_map)

    heading_count, table_count = audit_document(doc, headings)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(output_path)
    print(f"Created {output_path}")
    print(f"Audit passed: headings={heading_count}, tables={table_count}, sections={len(doc.sections)}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--diagram", type=Path, required=True)
    args = parser.parse_args()
    args.diagram.parent.mkdir(parents=True, exist_ok=True)
    build(args.input, args.output, args.diagram)


if __name__ == "__main__":
    main()
