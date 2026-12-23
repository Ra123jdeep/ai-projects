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


def chunk_documents(docs, size=120, overlap=20):
    out = []
    for d in docs:
        for i, text in enumerate(chunk_words(d["text"], size, overlap)):
            out.append({"doc_id": d["doc_id"], "chunk_id": i, "text": text})
    return out
