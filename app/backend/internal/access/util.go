package access

import (
	"errors"
	"regexp"

	"github.com/jackc/pgx/v5"
)

var uuidRe = regexp.MustCompile(`^[0-9a-fA-F-]{36}$`)

func isUUID(s string) bool { return uuidRe.MatchString(s) }

// IsUUID is exported for handlers that take ids from the URL.
func IsUUID(s string) bool { return isUUID(s) }

func isNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }
