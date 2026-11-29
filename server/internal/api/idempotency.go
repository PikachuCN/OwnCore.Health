package api

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/go-chi/chi/v5/middleware"

	"owncore.health/server/internal/imports"
)

const idempotencyTTL = 24 * time.Hour

type idempotencyResponseCapture struct {
	header http.Header
	status int
	buf    bytes.Buffer
}

func newIdempotencyResponseCapture() *idempotencyResponseCapture {
	return &idempotencyResponseCapture{
		header: make(http.Header),
	}
}

func (c *idempotencyResponseCapture) Header() http.Header {
	return c.header
}

func (c *idempotencyResponseCapture) WriteHeader(statusCode int) {
	c.status = statusCode
}

func (c *idempotencyResponseCapture) Write(b []byte) (int, error) {
	if c.status == 0 {
		c.status = http.StatusOK
	}
	return c.buf.Write(b)
}

// withIdempotency wraps a POST handler with persistent SQLite Idempotency-Key deduplication.
// Identical replays return the cached response without creating duplicate rows;
// reusing the same key with a different payload returns 409 idempotency_key_conflict.
func (s *server) withIdempotency(personScoped bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
		if key == "" || s.db == nil {
			next(w, r)
			return
		}
		principal := principalFromContext(r.Context())
		if principal == nil {
			writeError(w, r, http.StatusUnauthorized, "unauthenticated", "Authentication required.")
			return
		}

		personID := ""
		if personScoped {
			personID = personIDFromContext(r.Context())
		}

		// Read and hash request payload (boundary-invariant for multipart retries).
		rawBody, err := io.ReadAll(io.LimitReader(r.Body, imports.MaxUploadBytes+2*1024*1024))
		if err != nil {
			writeError(w, r, http.StatusBadRequest, "invalid_request_body", "Failed to read request body.")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(rawBody))

		reqHash := computeCanonicalRequestHash(r.Header.Get("Content-Type"), rawBody)

		// Look up existing idempotency record for (account_id, person_id, idempotency_key).
		var (
			storedMethod string
			storedPath   string
			storedHash   string
			storedStatus int
			storedBody   string
			expiresAtStr string
		)
		err = s.db.QueryRowContext(r.Context(), `
			SELECT request_method, request_path, request_hash, response_status, response_body_json, expires_at
			FROM idempotency_keys
			WHERE account_id = ? AND person_id = ? AND idempotency_key = ?
		`, principal.AccountID, personID, key).Scan(&storedMethod, &storedPath, &storedHash, &storedStatus, &storedBody, &expiresAtStr)
		if err == nil {
			expired := false
			if expT, parseErr := time.Parse(time.RFC3339Nano, expiresAtStr); parseErr == nil && !time.Now().UTC().Before(expT) {
				expired = true
			}
			if !expired {
				if storedMethod != r.Method || storedPath != r.URL.Path || storedHash != reqHash {
					writeError(w, r, http.StatusConflict, "idempotency_key_conflict", "Idempotency-Key was already used with a different request payload.")
					return
				}
				w.Header().Set("Content-Type", "application/json; charset=utf-8")
				w.Header().Set("X-Idempotency-Replayed", "true")
				if reqID := middleware.GetReqID(r.Context()); reqID != "" {
					w.Header().Set("X-Request-Id", reqID)
				}
				w.WriteHeader(storedStatus)
				_, _ = w.Write([]byte(storedBody))
				return
			}
			// Remove expired record before re-executing.
			_, _ = s.db.ExecContext(r.Context(), `
				DELETE FROM idempotency_keys WHERE account_id = ? AND person_id = ? AND idempotency_key = ?
			`, principal.AccountID, personID, key)
		} else if err != sql.ErrNoRows {
			writeError(w, r, http.StatusInternalServerError, "idempotency_lookup_failed", "Failed to verify idempotency state.")
			return
		}

		// Execute handler and capture response.
		capW := newIdempotencyResponseCapture()
		next(capW, r)

		status := capW.status
		if status == 0 {
			status = http.StatusOK
		}
		respBytes := capW.buf.Bytes()

		if status >= 200 && status < 300 {
			now := time.Now().UTC()
			_, _ = s.db.ExecContext(r.Context(), `
				INSERT OR REPLACE INTO idempotency_keys (
					account_id, person_id, idempotency_key, request_method, request_path,
					request_hash, response_status, response_body_json, created_at, expires_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`, principal.AccountID, personID, key, r.Method, r.URL.Path, reqHash, status,
				string(respBytes), now.Format(time.RFC3339Nano), now.Add(idempotencyTTL).Format(time.RFC3339Nano))
		}

		for k, vals := range capW.header {
			for _, v := range vals {
				w.Header().Add(k, v)
			}
		}
		w.WriteHeader(status)
		_, _ = w.Write(respBytes)
	}
}

// computeCanonicalRequestHash hashes JSON bytes directly, and hashes multipart form fields + file bytes
// canonically so random client FormData boundaries on retries do not falsely trigger 409 conflicts.
func computeCanonicalRequestHash(contentType string, rawBody []byte) string {
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err == nil && strings.HasPrefix(mediaType, "multipart/") && params["boundary"] != "" {
		mr := multipart.NewReader(bytes.NewReader(rawBody), params["boundary"])
		parts := make([]string, 0)
		for {
			part, nextErr := mr.NextPart()
			if nextErr == io.EOF {
				break
			}
			if nextErr != nil {
				// Fall back to raw bytes if malformed multipart.
				sum := sha256.Sum256(rawBody)
				return hex.EncodeToString(sum[:])
			}
			data, _ := io.ReadAll(part)
			_ = part.Close()
			dSum := sha256.Sum256(data)
			parts = append(parts, part.FormName()+"|"+part.FileName()+"|"+hex.EncodeToString(dSum[:]))
		}
		sort.Strings(parts)
		h := sha256.New()
		for _, p := range parts {
			_, _ = h.Write([]byte(p))
			_, _ = h.Write([]byte("\n"))
		}
		return hex.EncodeToString(h.Sum(nil))
	}

	sum := sha256.Sum256(bytes.TrimSpace(rawBody))
	return hex.EncodeToString(sum[:])
}
