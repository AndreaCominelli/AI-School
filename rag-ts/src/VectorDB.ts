import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { voyageClient } from "./clients.ts";
import { voyage } from 'voyage-ai-provider';
import type { Embedding, EmbeddingModel, RerankingModel, RerankResult } from "ai";
import {
    toErrorMessage,
    readFileSync,
    type Chunk,
    computeAbsolutePath,
} from "./utils.ts";
import { embed, embedMany, rerank } from "ai";
import { BM25 } from 'fast-bm25';
import { QdrantClient } from '@qdrant/js-client-rest';
import type { IVectorDB } from "./IVectorDB.ts";

const COLLECTION_NAME = "rag-papers";

class VectorDB implements IVectorDB {
    private static vectorDb: VectorDB | undefined = undefined;
    private embeddingModel: EmbeddingModel;
    private rerankingModel: RerankingModel;
    private inputData: Chunk[];
    private embeddings: Embedding[] = [];
    private embeddedQueryCache: Map<String, Embedding> = new Map();
    private bm25: BM25;
    private qdrantClient: QdrantClient | undefined;

    private constructor(inputFilesString: string[], embedModelName?: string, rerankModelName?: string) {
        this.embeddingModel = voyageClient.embeddingModel(
            embedModelName || process.env.VOYAGE_MODEL || "voyage-3-lite",
        );
        this.rerankingModel = voyage.reranking(
            rerankModelName || process.env.RERANK_MODEL || "rerank-2.5"
        );
        this.qdrantClient = new QdrantClient({
            host: process.env.QDRANT_HOST || 'localhost',
            port: +(process.env.QDRANT_PORT || 6333)
        });
        // the already converted chunks to json compatible string to Chunk
        this.inputData = inputFilesString.flatMap((stringFile) => JSON.parse(stringFile) as Chunk[]);
        this.bm25 = new BM25(this.inputData.map(
            (chunk) => ({ title: chunk.context, content: chunk.text }) 
        ));
    }

    static instance(
        inputDataDirPath: string,
        embedModelName?: string,
        rerankModelName?: string
    ): VectorDB {
        try {
            if (!this.vectorDb) {
                let inputFilesString: string[] = [];
                const coolPath = computeAbsolutePath(inputDataDirPath);
                fs.readdirSync(coolPath).forEach((fileName) => {
                    inputFilesString.push(readFileSync(path.resolve(coolPath, fileName)));
                })
                this.vectorDb = new VectorDB(inputFilesString, embedModelName, rerankModelName);
            }
            return this.vectorDb;
        } catch (err) {
            console.log(err);
            throw new Error(toErrorMessage(err));
        }
    }

    public async initDB() {
        if (!this.qdrantClient) {
            throw new Error(
                "QdrantClient not initialized",
            );
        }

        const collSize = (await this.qdrantClient.getCollection(COLLECTION_NAME)).points_count;
        if (collSize != undefined && collSize == 0) {
            if (!this.inputData || this.inputData.length === 0) {
                throw new Error(
                    "Cannot initialize DB: input data not provided",
                );
            }
            console.log("Saving embeddings on collection\n");
            const chunksText = this.inputData.map((chunk) => chunk.context + '\n\n' + chunk.text);
            const { embeddings } = await embedMany({
                model: this.embeddingModel,
                values: chunksText,
                providerOptions: {
                    voyage: {
                        inputType: "document",
                        outputDimension: 1024,
                        outputDtype: "float",
                    },
                },
            });

            const compatibleEmbeddings = embeddings.map((text, index) => {
                return {
                    id: index,
                    vector: embeddings[index],
                    payload: { text }
                }
            })
            this.qdrantClient.upsert(COLLECTION_NAME, {
                wait: true,
                points: compatibleEmbeddings
            });
        }
    }

    public async search(query: string, k = 10): Promise<RerankResult<Chunk>> {
        if (!this.qdrantClient) {
            throw new Error(
                "QdrantClient not initialized",
            );
        }

        let queryEmbedded: number[] = [];
        if (this.embeddedQueryCache.has(query)) {
            queryEmbedded = this.embeddedQueryCache.get(query) as Embedding;
        } else {
            const { embedding } = await embed({
                model: this.embeddingModel,
                value: query,
                providerOptions: {
                    voyage: {
                        inputType: "query",
                        outputDimension: 1024,
                        outputDtype: "float",
                    },
                },
            });
            queryEmbedded = embedding;
            this.embeddedQueryCache.set(query, queryEmbedded);
        }

        const queryResults = await this.qdrantClient.query(COLLECTION_NAME, {
            query: queryEmbedded,
            limit: k,
        });

        const chunkScoresEmbedded = queryResults.points
            .map((point) => ({
                index: point.id,
                score: point.score,
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, k);

        const chunkScoresBM25 = this.bm25.search(query, k);
        
        const bestDocuments: Chunk[] = []

        // retrieve indexes by embedding similarity
        const indexesByEmbedding: (string | number)[] = []
        for (const chunkScore of chunkScoresEmbedded) {
            const { index } = chunkScore;
            indexesByEmbedding.push(index);
        }

        // retrieve indexes by BM25
        const indexesByBM25: (string | number)[] = []
        for (const chunkScore of chunkScoresBM25) {
            const { index } = chunkScore;
            indexesByBM25.push(index);
        }

        const chunkScores = this.rrf([indexesByEmbedding, indexesByBM25]);
        for (const chunkScore of chunkScores) {
            const { id } = chunkScore;
            const document = this.inputData[id]; // correggere questo: id ora è l'id del punto generato da qdrant
            bestDocuments.push(document);
        }

        return this.rerank(bestDocuments, query);
    }

    private async rerank(documents: Chunk[], query: string, topK=3) {
        const rankedDocuments = await rerank({
            model: this.rerankingModel,
            documents: documents,
            query: query,
            topN: topK
        })

        return rankedDocuments;
    }

    // reciprocal rank fusion -> used to combine embeddings and bm25 results
    // per combinare i 2 risultati, guarda solo all'id del chunk recuperato e non al suo score originario
    // il nuovo score dipende dal fatto che la funzione abbia già incontrato quell'id:
    // se sì, lo score è: lo score già calcolato in precedenza + 1 / (k + index + 1)
    // k = 60 è un hyperparameter
    private rrf(chunksIndexes: (string | number)[][], k = 60) {
        const scores = new Map();
        for (const chunkIndex of chunksIndexes) {
            chunkIndex.forEach((id: string | number, index: number) => {
                scores.set(id, (scores.get(id) ?? 0) + 1 / (k + index + 1));
            });
        }
        return [...scores.entries()]
            .sort((a, b) => b[1] - a[1])
            .map(([id, score]) => ({ id, score } as {id: number, score: number}));
    }

    public getInputData(): Chunk[] {
        return this.inputData;
    }

    public getEmbeddingModel(): EmbeddingModel {
        return this.embeddingModel;
    }

    public getEmbeddings(): Embedding[] {
        return this.embeddings;
    }
}

export default VectorDB;
