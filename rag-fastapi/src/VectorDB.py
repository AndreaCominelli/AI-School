import voyageai
import os
from qdrant_client import QdrantClient
from schemas.types import Chunk, ChunkScore
import utils
from pathlib import Path
import json
from voyageai.object.embeddings import EmbeddingsObject
from voyageai.object.reranking import RerankingObject
from qdrant_client.conversions.common_types import Points, QueryResponse
import bm25s

COLLECTION_NAME: str = "rag-papers-py"

class VectorDB:
    vectorDb = None
    voyage = None
    qdrant = None
    inputData: list[Chunk] = None
    embeddedQueryCache: dict[str, list[float]] = None
    bm25 = None

    def __init__(self, inputFilesString: list[str], embedModelName = None, rerankModelName: str = None):
        self.voyage = voyageai.Client(
            api_key=os.getenv("VOYAGE_API_KEY")
        )
        self.qdrant = QdrantClient(
            host=os.getenv('QDRANT_HOST') or 'localhost',
            port=int(os.getenv('QDRANT_PORT')) if os.getenv('QDRANT_PORT') is not None else 6333
        )

        self.inputData = [
            Chunk(**chunk)
            for stringFile in inputFilesString
            for chunk in json.loads(stringFile)
        ]
        self.embeddedQueryCache = dict()
        corpus = [
            {"id": index, "title": chunk.context, "content": chunk.text}
            for index, chunk in enumerate(self.inputData)
        ]

        corpus_tokens = bm25s.tokenize(
            [f"{doc['title']}\n\n{doc['content']}" for doc in corpus],
            stopwords="it",  # "en" se i documenti sono in inglese
        )
        self.bm25 = bm25s.BM25(corpus=corpus)
        self.bm25.index(corpus_tokens)


    @staticmethod
    async def instance(
        inputDataDirPath: str,
        embedModelName: str = None,
        rerankModelName: str = None
    ) -> VectorDB:
        try:
            if not VectorDB.vectorDb:
                inputFileString: list[str] = []
                coolPath = utils.computeAbsolutePath(inputDataDirPath)
                for filePath in sorted(Path(coolPath).iterdir()):
                    if filePath.is_file():
                        inputFileString.append(filePath.read_text(encoding="utf-8"))
                VectorDB.vectorDb = VectorDB(inputFileString, embedModelName, rerankModelName)
            await VectorDB._initDb(VectorDB.vectorDb)
            return VectorDB.vectorDb
        except (OSError, UnicodeDecodeError) as e:
            print(f"{type(e).__name__}: {e}")
            raise

    async def _initDb(self: VectorDB):
        if not self.qdrant:
            raise RuntimeError("QdrantClient not initialized")

        collSize = self.qdrant.get_collection(COLLECTION_NAME).points_count
        if collSize is not None and collSize == 0:
            if self.inputData == None or len(self.inputData) == 0:
                raise RuntimeError("Cannot initialize DB: input data not provided")

            chunksText: list[str] = [
                chunk.context + '\n\n' + chunk.text
                for chunk in self.inputData
            ]
            
            embeddings: EmbeddingsObject = self.voyage.embed(
                texts=chunksText,
                model=os.getenv("VOYAGE_MODEL") or "voyage-3.5",
                input_type="document",
                output_dimension=1024,
                output_dtype="float"
            )

            points: Points = utils.convertToPoints(embeddings, self.inputData)
            if len(points) != 0:
                self.qdrant.upsert(
                    COLLECTION_NAME,
                    points
                )

    async def search(self: VectorDB, query: str, k = 10) -> RerankingObject:
        if not self.qdrant:
            raise RuntimeError("QdrantClient not initialized")

        queryEmbedded: list[float] = []
        if self.embeddedQueryCache.get(query):
            queryEmbedded = self.embeddedQueryCache.get(query)
        else:
            embeddings: EmbeddingsObject = self.voyage.embed(
                texts=[query],
                model=os.getenv("VOYAGE_MODEL") or "voyage-3.5",
                input_type="document",
                output_dimension=1024,
                output_dtype="float"
            )
            queryEmbedded = [
                e
                for embed in embeddings.embeddings
                for e in embed
            ]
            self.embeddedQueryCache[query] = queryEmbedded

        response: QueryResponse = self.qdrant.query_points(
            COLLECTION_NAME,
            queryEmbedded
        )

        chunkScoresEmbedded = sorted(
            (
                {"index": point.id, "score": point.score}
                for point in response.points
            ),
            key=lambda x: x["score"],
            reverse=True,
        )[:k]

        query_tokens = bm25s.tokenize(query)
        chunkScoresBM25 = self.bm25.retrieve(query_tokens, k=k, return_as="documents")

        bestDocuments: list[Chunk] = []

        # retrieve indexes by embedding similarity
        indexesByEmbedding: list[str|float] = []
        for chunkScore in chunkScoresEmbedded:
            indexesByEmbedding.append(chunkScore.get("index"))

        # retrieve indexes by bm25
        indexesByBM25: list[int] = [doc["id"] for doc in chunkScoresBM25[0]]

        chunkScore = self._rrf([indexesByEmbedding, indexesByBM25])
        for score in chunkScore:
            id = score.id
            document: Chunk = self.inputData[id]
            bestDocuments.append(document)

        return self._rerank(bestDocuments, query)

    def _rerank(self, chunks: list[Chunk], query: str, k=3):
        response: RerankingObject = self.voyage.rerank(
            query,
            documents=[
                chunk.text
                for chunk in chunks
            ],
            model=os.getenv("RERANK_MODEL") or "rerank-2.5",
            top_k=k
        )

        return response

    def _rrf(
        self, chunksIndexes: list[list[str | int]], k: int = 60
    ) -> list[ChunkScore]:
        scores: dict[str | int, float] = {}

        for chunkIndex in chunksIndexes:
            for index, id_ in enumerate(chunkIndex):
                scores[id_] = scores.get(id_, 0) + 1 / (k + index + 1)

        return [
            ChunkScore(**{"id": id_, "score": score})
            for id_, score in sorted(scores.items(), key=lambda x: x[1], reverse=True)
        ]

        


            
