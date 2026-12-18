from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import SecretStr

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra='ignore')
    anthropic_model: str
    anthropic_api_key: SecretStr
    voyage_model: str
    rerank_model: str
    voyage_api_key: SecretStr
    qdrant_host: str
    qdrant_port: str


config = Settings()