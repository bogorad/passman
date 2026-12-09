// Command tlsproxy terminates TLS for a browser that insists on https and
// forwards every request to a plain-http backend on loopback. The new
// Bitwarden web vault rejects an http server URL, but rbw-ng talks plain
// http to the same Vaultwarden. The proxy makes one Vaultwarden reachable
// both ways. It makes a fresh self-signed certificate at startup.
package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"flag"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"time"
)

func selfSigned() tls.Certificate {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		log.Fatalf("tlsproxy: key: %v", err)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		log.Fatalf("tlsproxy: serial: %v", err)
	}
	tmpl := x509.Certificate{
		SerialNumber: serial,
		Subject:      pkix.Name{CommonName: "passman-vault-e2e"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(24 * time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     []string{"localhost"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, &tmpl, &tmpl, &key.PublicKey, key)
	if err != nil {
		log.Fatalf("tlsproxy: cert: %v", err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		log.Fatalf("tlsproxy: key marshal: %v", err)
	}
	certPEM := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER})
	cert, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		log.Fatalf("tlsproxy: keypair: %v", err)
	}
	return cert
}

func main() {
	listen := flag.String("listen", "127.0.0.1:0", "https listen address")
	target := flag.String("target", "", "plain-http backend URL")
	certPath := flag.String("cert", "", "write the certificate PEM here")
	flag.Parse()
	if *target == "" {
		log.Fatal("tlsproxy: -target is required")
	}
	u, err := url.Parse(*target)
	if err != nil {
		log.Fatalf("tlsproxy: target: %v", err)
	}
	cert := selfSigned()
	if *certPath != "" {
		pemBytes := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]})
		if err := os.WriteFile(*certPath, pemBytes, 0o600); err != nil {
			log.Fatalf("tlsproxy: write cert: %v", err)
		}
	}
	proxy := httputil.NewSingleHostReverseProxy(u)
	inner := proxy.Director
	proxy.Director = func(r *http.Request) {
		inner(r)
		r.Header.Set("X-Forwarded-Proto", "https")
		if r.Header.Get("X-Forwarded-For") == "" {
			r.Header.Set("X-Forwarded-For", r.RemoteAddr)
		}
	}
	srv := &http.Server{
		Addr:      *listen,
		Handler:   proxy,
		TLSConfig: &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12},
	}
	log.Printf("tlsproxy: https %s -> %s", *listen, *target)
	log.Fatal(srv.ListenAndServeTLS("", ""))
}
