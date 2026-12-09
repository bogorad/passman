// fakebroker is a stand-in Dux socket for the version-mismatch check.
// Usage: fakebroker SOCKET VERSION. On each connection it logs the time,
// sends {"version": VERSION, "type": "hello"} and logs the type of each line
// that Dux sends. It never sends vault data.
package main

import (
	"bufio"
	"encoding/json"
	"log"
	"net"
	"os"
	"syscall"
)

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: fakebroker SOCKET VERSION")
	}
	path, version := os.Args[1], os.Args[2]
	_ = os.Remove(path)
	old := syscall.Umask(0o077)
	l, err := net.Listen("unix", path)
	syscall.Umask(old)
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("listening on %s, hello version %s", path, version)
	hello, _ := json.Marshal(map[string]string{"version": version, "type": "hello"})
	for n := 1; ; n++ {
		c, err := l.Accept()
		if err != nil {
			log.Fatal(err)
		}
		go func(c net.Conn, n int) {
			defer c.Close()
			log.Printf("connection %d opened", n)
			_, _ = c.Write(append(hello, '\n'))
			s := bufio.NewScanner(c)
			for s.Scan() {
				var m struct{ Type, Version string }
				if json.Unmarshal(s.Bytes(), &m) != nil {
					log.Printf("connection %d got a bad line", n)
					continue
				}
				log.Printf("connection %d got type=%s version=%s", n, m.Type, m.Version)
			}
			log.Printf("connection %d closed", n)
		}(c, n)
	}
}
