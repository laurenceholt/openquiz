FROM ghcr.io/astral-sh/uv:0.9.26 AS uv
FROM python:3.12-slim
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /school
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PATH="/school/.venv/bin:$PATH"
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project --no-cache
COPY openquizme/ openquizme/
COPY migrations/ migrations/
COPY examples/ examples/
COPY docs/ docs/
COPY LICENSE* NOTICE.md ./
# Keep the non-root service runnable when the installer extracted sources with umask 077.
RUN chmod -R a+rX openquizme migrations examples docs
USER 65532:65532
EXPOSE 8766
CMD ["uvicorn","openquizme.web:app","--host","0.0.0.0","--port","8766","--no-access-log","--no-proxy-headers"]
