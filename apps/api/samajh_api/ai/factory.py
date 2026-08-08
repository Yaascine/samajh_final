"""Provider selection.

The important behaviour here is what does *not* happen: when the configured
provider is Ollama and Ollama is down, this module does not quietly hand back
a mock. Falling back to fixtures without saying so would let a live classroom
session fill up with invented results. The caller gets the Ollama provider and
an honest failing health check, and decides what to do.
"""

from __future__ import annotations

from functools import lru_cache

from samajh_api.ai.base import AIProvider
from samajh_api.ai.ollama_provider import OllamaAIProvider
from samajh_api.ai.providers import ManualReviewProvider, MockAIProvider
from samajh_api.core.config import Settings, get_settings


def build_provider(settings: Settings) -> AIProvider:
    """Construct the provider named in configuration."""
    name = (settings.samajh_ai_provider or "ollama").strip().lower()

    if name == "mock":
        return MockAIProvider()
    if name == "manual":
        return ManualReviewProvider()
    if name == "ollama":
        return OllamaAIProvider(
            base_url=settings.ollama_base_url,
            model=settings.ollama_model,
            timeout_seconds=settings.ollama_timeout_seconds,
            keep_alive=settings.ollama_keep_alive,
            max_concurrency=settings.samajh_ai_max_concurrency,
            debug=settings.samajh_debug,
        )

    raise ValueError(
        f"Unknown SAMAJH_AI_PROVIDER {name!r}. Expected: ollama, mock, manual."
    )


@lru_cache
def get_provider() -> AIProvider:
    """Memoised provider used as a FastAPI dependency."""
    return build_provider(get_settings())


def reset_provider() -> None:
    """Clear the cached provider. Used by tests that change configuration."""
    get_provider.cache_clear()
