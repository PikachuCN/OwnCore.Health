package storage

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
)

const (
	EncryptionSchemeNone      = "none"
	EncryptionSchemeAES256GCM = "aes-256-gcm"
)

var (
	// ErrAttachmentKeyRequired indicates encrypted data cannot be decrypted without HEALTHD_ATTACHMENT_KEY.
	ErrAttachmentKeyRequired = errors.New("attachment encryption key is required to decrypt aes-256-gcm payload")
	// ErrInvalidCiphertext indicates corrupted or tampered encrypted payload.
	ErrInvalidCiphertext = errors.New("invalid encrypted attachment payload")
)

// DeriveAttachmentAESKey derives a 32-byte AES-256 key via SHA-256 of the provided key material.
func DeriveAttachmentAESKey(keyMaterial string) []byte {
	sum := sha256.Sum256([]byte(keyMaterial))
	return sum[:]
}

// EncryptAESGCM encrypts plaintext using AES-256-GCM with a random 12-byte nonce prepended to the output.
func EncryptAESGCM(keyMaterial string, plaintext []byte) ([]byte, error) {
	if keyMaterial == "" {
		return nil, ErrAttachmentKeyRequired
	}
	block, err := aes.NewCipher(DeriveAttachmentAESKey(keyMaterial))
	if err != nil {
		return nil, fmt.Errorf("init aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init aes-gcm: %w", err)
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, fmt.Errorf("generate gcm nonce: %w", err)
	}
	return gcm.Seal(nonce, nonce, plaintext, nil), nil
}

// DecryptAESGCM decrypts a nonce-prefixed AES-256-GCM ciphertext produced by EncryptAESGCM.
func DecryptAESGCM(keyMaterial string, ciphertext []byte) ([]byte, error) {
	if keyMaterial == "" {
		return nil, ErrAttachmentKeyRequired
	}
	block, err := aes.NewCipher(DeriveAttachmentAESKey(keyMaterial))
	if err != nil {
		return nil, fmt.Errorf("init aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("init aes-gcm: %w", err)
	}
	nonceSize := gcm.NonceSize()
	if len(ciphertext) < nonceSize {
		return nil, ErrInvalidCiphertext
	}
	nonce, data := ciphertext[:nonceSize], ciphertext[nonceSize:]
	plaintext, err := gcm.Open(nil, nonce, data, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrInvalidCiphertext, err)
	}
	return plaintext, nil
}
