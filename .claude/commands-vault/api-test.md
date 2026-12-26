HTTP API endpoint testing. Send GET/POST/PUT/DELETE requests, analyze status + response, assertions.

# Required Tools
- Bash (badi dev api-test)

# Safety Rules
- GET and HEAD requests to the URL the user named need no question. POST, PUT, PATCH and DELETE
  can change or delete data: unless the target is a local development server, show the method, the
  URL and the body, then wait for a clear yes in this conversation. No answer means no.
- Never write the value of a token, password, cookie or API key into the conversation, a report or
  a file. Pass it from an environment variable (`$TOKEN`), not as text in the command.
- The CLI hides the values of request headers that can carry credentials and of `Set-Cookie`. It
  also hides a user name and password typed into the URL (`user:password@`). It prints the rest
  of the URL, the other response headers and the body (long ones are cut); a token in them can be
  shown. When you report a result, leave out `Authorization`, `Cookie` and `Set-Cookie` values and
  tokens in the URL, a header or the body, or replace them with `[secret hidden]`.

# Procedure

### Step 1: Simple GET
```bash
badi dev api-test https://api.example.com/users
```

### Step 2: Advanced Usage

```bash
# POST with a body
badi dev api-test https://api.example.com/users \
  --method POST \
  --body '{"name":"Ali","email":"a@b.com"}'

# Auth header
badi dev api-test https://api.example.com/me \
  --header "Authorization: Bearer $TOKEN"

# Status assertion
badi dev api-test https://api.example.com/health \
  --expect 200

# Multiple headers
badi dev api-test https://api.example.com/data \
  --header "Authorization: Bearer $TOKEN" \
  --header "X-Custom: Y"
```

### Step 3: Output

- **Status + Duration** (ms)
- **Size** (KB)
- **Content-Type**
- **All response headers**
- **Body** (JSON pretty print or text)
- **Assertion result** (if --expect was used)

### Step 4: Usage Scenarios

**Health check:**
```bash
badi dev api-test https://app.com/health --expect 200
```

**New endpoint test:**
```bash
badi dev api-test http://localhost:3000/api/users/1
```

**Production smoke test:**
```bash
for endpoint in /health /api/v1/status /api/v1/metrics; do
  badi dev api-test https://app.com$endpoint --expect 200 || exit 1
done
```

**Auth flow test:**
```bash
# Login
badi dev api-test https://api.com/login --method POST --body '{"u":"x","p":"y"}'
# The user exports the token as TOKEN; do not repeat it
badi dev api-test https://api.com/me --header "Authorization: Bearer $TOKEN"
```

### Step 5: CI Integration

```yaml
- name: API Smoke Test
  run: |
    badi dev api-test ${{ env.API_URL }}/health --expect 200
    badi dev api-test ${{ env.API_URL }}/api/v1/version --expect 200
```

# Example

```
/api-test https://api.github.com/users/octocat --expect 200
```
