// staticd serves one directory over HTTP on a loopback address for the
// Passman live test (fixture pages). Usage: staticd ADDR DIR
package main

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
)

func main() {
	if len(os.Args) != 3 || !strings.HasPrefix(os.Args[1], "127.0.0.1:") {
		fmt.Fprintln(os.Stderr, "usage: staticd 127.0.0.1:PORT DIR")
		os.Exit(2)
	}
	files := http.FileServer(http.Dir(os.Args[2]))
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		log.Printf("%s %s", r.Method, r.URL.Path)
		w.Header().Set("Cache-Control", "no-store")
		files.ServeHTTP(w, r)
	})
	log.Printf("serving %s on http://%s/", os.Args[2], os.Args[1])
	log.Fatal(http.ListenAndServe(os.Args[1], handler))
}
