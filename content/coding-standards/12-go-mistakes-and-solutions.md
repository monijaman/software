---
title: "Go: Mistakes and Solutions"
summary: "Idiomatic Go rules and the mistakes that cause real failures: ignored errors, nil maps and interfaces, slice sharing, goroutine leaks, data races and missing timeouts."
level: Intermediate
tags: [coding-standards, go, goroutines, errors, concurrency, mistakes]
---

## The standard in short

- `gofmt` decides the format. Run `go vet` and `golangci-lint` in CI.
- Handle each error where it appears, and keep the main path on the left.
- Accept interfaces, return concrete types.
- Define a small interface where it is **used**, not where it is implemented.
- Pass `context.Context` as the first parameter.
- Run tests with `go test -race ./...`.

## Error mistakes

### 1. Ignoring an error

```go
// ❌ If the file is missing, data is nil and the program continues
data, _ := os.ReadFile("config.json")

// ✅
data, err := os.ReadFile("config.json")
if err != nil {
	return fmt.Errorf("read config: %w", err)
}
```

### 2. Comparing wrapped errors with `==`

```go
if err == sql.ErrNoRows { }          // ❌ false once the error is wrapped
if errors.Is(err, sql.ErrNoRows) { } // ✅
```

Use `%w` to wrap (keeps the cause) and `errors.As` to find a specific error type.

### 3. Log and return

Doing both prints the same failure many times. Return it with context, and log once at the top.

### 4. `panic` for normal failures

Bad input is not a reason to panic. Return an error, and keep `panic` for broken assumptions inside the program.

## Data mistakes

### 5. Writing to a nil map

```go
var counts map[string]int
counts["a"]++ // ❌ panic: assignment to entry in nil map

counts := make(map[string]int) // ✅
counts["a"]++
```

Reading from a nil map is safe, and appending to a nil slice is also safe.

### 6. Slices that share memory

```go
all := []int{1, 2, 3, 4}
first := all[:2]
first = append(first, 99)
fmt.Println(all) // ❌ [1 2 99 4]: append wrote into the shared array

first := slices.Clone(all[:2]) // ✅ independent copy
```

### 7. The nil interface trap

```go
type MyErr struct{}

func (*MyErr) Error() string { return "failed" }

// ❌ Returns a non-nil error holding a nil pointer
func check() error {
	var e *MyErr
	return e
}

// ✅ Return a plain nil
func check() error {
	return nil
}
```

With the first version, `check() != nil` is true.

### 8. Changing a copy

```go
for _, u := range users {
	u.Active = true // ❌ u is a copy
}
for i := range users {
	users[i].Active = true // ✅
}
```

The same applies to methods: a value receiver changes a copy, so use a pointer receiver to modify.

### 9. Fields that never reach JSON

```go
type User struct {
	name string // ❌ unexported, so encoding/json skips it
}
type User struct {
	Name string `json:"name"` // ✅
}
```

## Concurrency mistakes

### 10. Goroutine leaks

```go
// ❌ If the caller stops listening, this goroutine waits forever
func search(q string) <-chan string {
	ch := make(chan string)
	go func() { ch <- slowSearch(q) }()
	return ch
}

// ✅ A buffer of one lets the goroutine finish
func search(q string) <-chan string {
	ch := make(chan string, 1)
	go func() { ch <- slowSearch(q) }()
	return ch
}
```

> 💡 Before writing `go`, answer: *how does this goroutine stop?*

### 11. Data races

```go
// ❌ Lost updates
count := 0
for range 100 {
	go func() { count++ }()
}

// ✅ Synchronised, and we wait for all of them
var count atomic.Int64
var wg sync.WaitGroup
for range 100 {
	wg.Add(1)
	go func() {
		defer wg.Done()
		count.Add(1)
	}()
}
wg.Wait()
```

Writing to a normal map from several goroutines can crash the whole program. Protect it with a `sync.Mutex`.

### 12. `wg.Add` inside the goroutine

`Wait` may run before `Add`. Call `Add` **before** `go`, or use `wg.Go(func() { ... })`, available since Go 1.25.

### 13. Copying a mutex

Passing a struct that contains a `sync.Mutex` by value copies the lock. Use a pointer. `go vet` finds this.

## Server mistakes

### 14. No timeouts

```go
// ❌ http.Get uses a client with no timeout
resp, err := http.Get(url)

// ✅
client := &http.Client{Timeout: 5 * time.Second}
resp, err := client.Get(url)
if err != nil {
	return err
}
defer resp.Body.Close()
```

Create the client once and reuse it. Also set `ReadHeaderTimeout` on your `http.Server`.

### 15. `defer` inside a long loop

`defer` runs when the **function** ends, not the loop step. Opening 10,000 files this way keeps them all open. Move the loop body into its own function.

### 16. Dropping the context

```go
rows, err := db.Query("SELECT ...")                       // ❌ continues after the client leaves
rows, err := db.QueryContext(r.Context(), "SELECT ...")   // ✅
```

After reading rows, also `defer rows.Close()` and check `rows.Err()`.

## What AI often gets wrong

| AI output | Better |
| --- | --- |
| Java style: `IUserService`, `GetName()` | `UserService`, `Name()` |
| An interface for every struct | Add one when a consumer needs it |
| `pkg/utils` with everything | Packages named by purpose |
| `item := item` in loops | Not needed when `go.mod` says Go 1.22 or later |
| `ioutil.ReadFile` | `os.ReadFile` |
| A channel for a simple counter | `sync.Mutex` or `atomic` |
| `interface{}` everywhere | A concrete type, or generics |

## Key takeaways

- Never write `_` for an error without a reason.
- Know when slices and maps share memory.
- Every goroutine needs an ending, every network call a timeout, and every CI run `-race`.

**Go deeper:** [Go Concurrency](/learn/programming-languages/go-concurrency).
