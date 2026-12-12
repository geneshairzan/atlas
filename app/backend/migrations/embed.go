// Package migrations embeds the SQL migrations so the atlas binary can apply them.
package migrations

import "embed"

//go:embed meta/_journal.json *.sql
var FS embed.FS
