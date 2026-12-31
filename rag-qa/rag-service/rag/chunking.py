import re


def chunk_words(text, size=120, overlap=20):
    """Split text into pieces of `size` words. Neighbours share `overlap` words."""
    if not 0 <= overlap < size:
        raise ValueError("need 0 <= overlap < size")
    words = text.split()
    step = size - overlap
    chunks = []
    for start in range(0, len(words), step):
        piece = words[start:start + size]
        if piece:
            chunks.append(" ".join(piece))
        if start + size >= len(words):
            break
    return chunks


def _is_heading_line(line):
    stripped = line.strip()
    if not stripped:
        return False
    if stripped.startswith("#"):
        return True
    if re.match(r"^\d+\.\s+[A-Z][\w\s&/-]{1,60}$", stripped):
        return True
    if stripped.endswith(":") and len(stripped.split()) <= 6:
        return True
    return False


def _split_sections_by_heading(text):
    """Split text on headings and blank-line sections, returning (heading, section_text) pairs."""
    sections = []
    current_heading = None
    buffer = []

    for line in text.splitlines():
        stripped = line.strip()
        if _is_heading_line(line):
            if buffer:
                sections.append((current_heading, "\n".join(buffer).strip()))
                buffer = []
            current_heading = stripped.lstrip("#").rstrip(":").strip()
            buffer.append(stripped)
        elif not stripped:
            if buffer:
                sections.append((current_heading, "\n".join(buffer).strip()))
                buffer = []
        else:
            buffer.append(stripped)

    if buffer:
        sections.append((current_heading, "\n".join(buffer).strip()))

    return [(h, t) for h, t in sections if t]


def chunk_documents(docs, size=120, overlap=20, strategy="fixed"):
    """Chunk documents using 'fixed' word windows or 'by_heading' section splitting."""
    if strategy not in ("fixed", "by_heading"):
        raise ValueError(f"Unsupported chunking strategy: {strategy!r}")

    out = []
    for d in docs:
        if strategy == "fixed":
            for i, text in enumerate(chunk_words(d["text"], size, overlap)):
                out.append({
                    "doc_id": d["doc_id"],
                    "chunk_id": i,
                    "section_heading": None,
                    "position": i,
                    "text": text,
                })
        else:
            pos = 0
            for heading, sec_text in _split_sections_by_heading(d["text"]):
                for piece in chunk_words(sec_text, size=size, overlap=overlap):
                    out.append({
                        "doc_id": d["doc_id"],
                        "chunk_id": pos,
                        "section_heading": heading,
                        "position": pos,
                        "text": piece,
                    })
                    pos += 1
    return out
