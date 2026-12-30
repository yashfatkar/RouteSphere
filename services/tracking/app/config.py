import os


class Settings:
    database_url = os.getenv("DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/routesphere")
    db_schema = os.getenv("DB_SCHEMA", "routesphere")
    service_key = os.getenv("SERVICE_KEY", "dev-service-key")
    # Leave ASSIST_BASE_URL empty to use the built-in answer writer (no outside calls).
    assist_base_url = os.getenv("ASSIST_BASE_URL", "").rstrip("/")
    assist_model = os.getenv("ASSIST_MODEL", "")
    assist_key = os.getenv("ASSIST_API_KEY", "")
    assist_timeout_s = float(os.getenv("ASSIST_TIMEOUT_S", "8"))


settings = Settings()
