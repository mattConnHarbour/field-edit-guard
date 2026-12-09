"""Generate a synthetic audit-report DOCX from the demo's sample package."""

from itertools import count
from pathlib import Path
import re
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "linked-fields.docx"
OUTPUT = ROOT / "large-audit-report.docx"
SECTIONS = (
    ("Access management", "ACC", "Review privileged access and approval records"),
    ("Logging and monitoring", "LOG", "Confirm activity logs and alert routing"),
    ("Backup and recovery", "BAK", "Check backup completion and recovery evidence"),
    ("Change management", "CHG", "Verify deployment approval and test evidence"),
    ("Vendor oversight", "VEN", "Review vendor access and evidence of oversight"),
    ("Incident response", "INC", "Verify escalation contacts and response records"),
)
AREAS = ("production", "staging", "operations", "support", "corporate IT", "data services")
STATUSES = ("Approved", "Pending", "Needs review")
ROWS = 64
WIDTHS = (940, 3330, 2050, 2320)
PARAGRAPH_IDS = count(0x10000)


def text_run(text):
    return f'<w:r><w:t xml:space="preserve">{escape(text)}</w:t></w:r>'


def paragraph(content, *, paragraph_id=None, style=""):
    identifier = paragraph_id if paragraph_id is not None else next(PARAGRAPH_IDS)
    style_xml = f'<w:pStyle w:val="{style}"/>' if style else ""
    spacing = '<w:spacing w:after="70" w:before="20"/>' if not style else ""
    return f'<w:p w14:paraId="{identifier:08X}"><w:pPr>{style_xml}{spacing}</w:pPr>{content}</w:p>'


def locked_value(control_id, name, value):
    return (
        '<w:sdt><w:sdtPr>'
        f'<w:alias w:val="{name}"/><w:tag w:val="protected-{name}"/>'
        f'<w:id w:val="{control_id}"/><w:lock w:val="sdtLocked"/><w:text/>'
        f'</w:sdtPr><w:sdtContent>{text_run(value)}</w:sdtContent></w:sdt>'
    )


def row(paragraphs, *, header=False):
    header_prop = "<w:tblHeader/>" if header else ""
    cells = []
    for width, content in zip(WIDTHS, paragraphs):
        shading = '<w:shd w:fill="E6EEF8"/>' if header else ""
        cells.append(f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="dxa"/>{shading}</w:tcPr>{content}</w:tc>')
    return f'<w:tr><w:trPr><w:cantSplit/>{header_prop}</w:trPr>{"".join(cells)}</w:tr>'


def section_table(section_index, code, check):
    grid = "".join(f'<w:gridCol w:w="{width}"/>' for width in WIDTHS)
    rows = [row([paragraph(text_run(title)) for title in ("ID", "Audit check", "Result", "Reviewer notes")], header=True)]
    for index in range(1, ROWS + 1):
        record = f"{code}-{index:03d}"
        protected = locked_value(12000 + section_index * ROWS + index, record, STATUSES[(index - 1) % len(STATUSES)])
        rows.append(row([
            paragraph(text_run(record)),
            paragraph(text_run(f"{check} for {AREAS[(index - 1) % len(AREAS)]}.")),
            paragraph(text_run("Result: ") + protected),
            paragraph(text_run("Add reviewer notes here.")),
        ]))
    return (
        '<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="8640" w:type="dxa"/>'
        '<w:tblLayout w:type="fixed"/></w:tblPr>'
        f'<w:tblGrid>{grid}</w:tblGrid>{"".join(rows)}</w:tbl>'
    )


body = [
    paragraph(text_run("Audit evidence report"), style="Title"),
    paragraph(text_run("Synthetic audit data. Result fields are protected. Reviewer notes are editable.")),
    paragraph(text_run("Opening notes. Add a summary here."), paragraph_id=0x00123001),
]
for section_index, (title, code, check) in enumerate(SECTIONS):
    body.extend((paragraph(text_run(title), style="Heading1"), section_table(section_index, code, check)))
body.append(paragraph(text_run("Closing notes. Add a follow-up here."), paragraph_id=0x00123002))

with ZipFile(SOURCE) as template, ZipFile(OUTPUT, "w", ZIP_DEFLATED) as report:
    for entry in template.infolist():
        data = template.read(entry)
        if entry.filename == "word/document.xml":
            xml = data.decode()
            section = re.search(r"<w:sectPr\b.*?</w:sectPr>", xml, re.DOTALL).group()
            data = re.sub(r"<w:body>.*?</w:body>", lambda _: f'<w:body>{"".join(body)}{section}</w:body>', xml, flags=re.DOTALL).encode()
        elif entry.filename == "docProps/core.xml":
            data = re.sub(rb"<dc:title>.*?</dc:title>", b"<dc:title>Synthetic audit evidence report</dc:title>", data)
        report.writestr(entry, data)

with ZipFile(OUTPUT) as report:
    assert report.testzip() is None
    word = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    document = ET.fromstring(report.read("word/document.xml"))
    tables = document.findall(".//w:tbl", word)
    locks = document.findall(".//w:sdtPr/w:lock", word)
    assert len(tables) == len(SECTIONS)
    assert all(len(table.findall("w:tr", word)) == ROWS + 1 for table in tables)
    assert len(locks) == len(SECTIONS) * ROWS
    assert all(lock.get(f'{{{word["w"]}}}val') == "sdtLocked" for lock in locks)
    print(f"{OUTPUT.name}: {len(tables)} tables, {ROWS} data rows each, {len(locks)} locked results.")
