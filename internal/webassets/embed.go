package webassets

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var rawFS embed.FS

func FS() (fs.FS, error) {
	return fs.Sub(rawFS, "dist")
}
