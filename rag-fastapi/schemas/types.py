from dataclasses import dataclass

@dataclass
class Chunk:
    context: str
    text: str
    page: int
    id: str

@dataclass
class ChunkScore:
    id: int
    score: float
    