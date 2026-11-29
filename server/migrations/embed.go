package migrations

import "embed"

// FS embeds all goose SQL migration files for healthd.
//
//go:embed *.sql
var FS embed.FS
