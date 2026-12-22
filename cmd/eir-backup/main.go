package main

import (
	"context"
	"eir/internal/backup"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	_ "time/tzdata"
)

func run() error {
	usage := errors.New("eir-backup list|verify|restore --config storage.yaml [--identity recovery.key --snapshot ID --output NEW_DIR]")
	if len(os.Args) < 2 {
		return usage
	}
	flags := flag.NewFlagSet("eir-backup", flag.ContinueOnError)
	config := flags.String("config", "storage.yaml", "存储配置文件")
	key := flags.String("identity", "", "恢复文件")
	id := flags.String("snapshot", "", "版本 ID")
	output := flags.String("output", "", "新的文件目录")
	if e := flags.Parse(os.Args[2:]); e != nil {
		return e
	}
	cmd := os.Args[1]
	if flags.NArg() != 0 || cmd != "list" && cmd != "restore" && cmd != "verify" || (cmd == "restore") != (*output != "") || cmd != "list" && (*key == "" || *id == "") {
		return usage
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	a, e := backup.OpenArchive(*config, *key)
	if e != nil {
		return e
	}
	if cmd == "list" {
		return a.List(ctx, os.Stdout)
	}
	proof, e := a.Recover(ctx, *id, *output, os.Getenv("EIR_RESTORE_DATABASE_URL"))
	if e != nil {
		return e
	}
	if cmd == "restore" {
		fmt.Println("已恢复数据库及文件，服务保持停止")
	}
	fmt.Println("完整解密校验通过，回执", proof)
	return nil
}
func main() {
	if e := run(); e != nil {
		fmt.Fprintln(os.Stderr, e)
		os.Exit(1)
	}
}
