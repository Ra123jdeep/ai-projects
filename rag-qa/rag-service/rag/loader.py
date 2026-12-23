from pathlib import Path


def load_documents(folder):
    """Read .txt, .md and .pdf files. Returns [{'doc_id', 'text'}]."""
    docs = []
    for p in sorted(Path(folder).rglob("*")):
        suffix = p.suffix.lower()
        if suffix in {".txt", ".md"}:
            text = p.read_text(encoding="utf-8")
        elif suffix == ".pdf":
            from pypdf import PdfReader
            text = "\n".join(pg.extract_text() or "" for pg in PdfReader(str(p)).pages)
        else:
            continue
        if text.strip():
            docs.append({"doc_id": p.name, "text": text})
    return docs
