package broker

import (
	"bytes"
	"context"
	"errors"
	"strconv"
)

// rbw-ng item commands for the edit path. Values travel on stdin only and the
// returned buffers are cleared by the caller. Only stable error codes cross
// this boundary.

const (
	editFolderListLimit = 1 << 20
	editGenerateLimit   = 1024
)

// rbwCode returns the stable rbw-ng error code behind err, or "".
func rbwCode(err error) string {
	var ce *CommandError
	if errors.As(err, &ce) {
		return ce.Code
	}
	return ""
}

// ItemGet runs `rbw item get -- <id>` and returns the full item JSON. The
// caller clears the buffer: it holds the password, the TOTP and the history.
func (r *RBWBackend) ItemGet(ctx context.Context, id string) ([]byte, error) {
	if !rbwID.MatchString(id) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.run(guard, []string{"item", "get", "--", id}, nil, explorerMaxRawGet)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(data)
		return nil, guard.Err()
	}
	return data, nil
}

// ItemEdit runs `rbw item edit -- <id>` with the item JSON on stdin and
// returns the saved item without secrets. The caller clears the input and the
// reply.
func (r *RBWBackend) ItemEdit(ctx context.Context, id string, doc []byte) ([]byte, error) {
	if !rbwID.MatchString(id) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	out, err := r.run(guard, []string{"item", "edit", "--", id}, doc, explorerMaxRawGet)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(out)
		return nil, guard.Err()
	}
	return out, nil
}

// ItemCreate runs `rbw item create` with the new item JSON on stdin and returns
// the saved item without secrets. The caller clears the input and the reply.
func (r *RBWBackend) ItemCreate(ctx context.Context, doc []byte) ([]byte, error) {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	out, err := r.run(guard, []string{"item", "create"}, doc, explorerMaxRawGet)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(out)
		return nil, guard.Err()
	}
	return out, nil
}

// ItemDelete runs `rbw item delete -- <id>`, which moves the item to the trash.
// It returns the saved (trashed) item without secrets. The caller clears the
// reply.
func (r *RBWBackend) ItemDelete(ctx context.Context, id string) ([]byte, error) {
	if !rbwID.MatchString(id) {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	out, err := r.run(guard, []string{"item", "delete", "--", id}, nil, explorerMaxRawGet)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(out)
		return nil, guard.Err()
	}
	return out, nil
}

// FolderList runs `rbw folder list` and returns the raw JSON array of folders.
// It holds no secret. The caller clears the buffer.
func (r *RBWBackend) FolderList(ctx context.Context) ([]byte, error) {
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	if _, err = r.run(guard, []string{"unlocked"}, nil, 4096); err != nil {
		return nil, err
	}
	data, err := r.run(guard, []string{"folder", "list"}, nil, editFolderListLimit)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(data)
		return nil, guard.Err()
	}
	return data, nil
}

// Generate runs `rbw generate <length>`. It writes nothing and needs no login.
// The caller clears the returned password buffer.
func (r *RBWBackend) Generate(ctx context.Context, length int) ([]byte, error) {
	if length < editMinGenerate || length > editMaxGenerate {
		return nil, errInvalid
	}
	guard, cancel, err := r.guarded(ctx)
	if err != nil {
		return nil, err
	}
	defer cancel()
	data, err := r.run(guard, []string{"generate", strconv.Itoa(length)}, nil, editGenerateLimit)
	if err != nil {
		return nil, err
	}
	if guard.Err() != nil {
		clear(data)
		return nil, guard.Err()
	}
	data = bytes.TrimRight(data, "\r\n")
	if len(data) == 0 {
		clear(data)
		return nil, errInvalid
	}
	return data, nil
}

// RefreshIndex drops the match index and rebuilds it in the background after a
// successful write. Like Sync, it never waits for the rebuild.
func (r *RBWBackend) RefreshIndex() {
	r.dropIndex()
	r.startBackgroundBuild()
}
