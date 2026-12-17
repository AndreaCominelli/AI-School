from pathlib import Path
from voyageai.object.embeddings import EmbeddingsObject
from qdrant_client.conversions.common_types import Points, PointStruct
from typing import Sequence
from schemas.types import Chunk
from dataclasses import asdict

def computeAbsolutePath(file_dir_name: str) -> Path:
    return Path(__file__).resolve().parent / file_dir_name

def convertToPoints(embeddings: EmbeddingsObject, inputData: list[Chunk]) -> Points:
    if embeddings is not None and embeddings.embeddings:
        return [
            PointStruct(
                id=index,
                vector=embed,
                payload=asdict(chunk)
            )
            for index, (chunk, embed) in enumerate(
                zip(inputData, embeddings.embeddings, strict=True)
            )
        ]
    return []