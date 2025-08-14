# Development Environment Configuration

This directory contains consolidated Kubernetes configurations for the development environment.

## Files

### `secrets-template.yml`
Template file with placeholder values for all secrets. Use this as a reference for what secrets need to be configured.

### `secrets-applied.yml` 
**⚠️ EXCLUDED FROM GIT** - Contains actual secret values for deployment. 

**Current Status:**
- ✅ Stripe secrets: Contains actual test API keys from current deployment
- ❌ Auth0 secrets: Need to be filled with real values
- ❌ YouTube API key: Need to be filled with real value  
- ❌ GCP service account: Need to be filled with real key
- ❌ Replicate token: Need to be filled with real token
- ❌ Chat Copilot API key: Need to be filled if required

### `gcp-config.yml`
ConfigMap with GCP-specific configuration values for development environment.

## Usage

1. **Copy template to applied file** (if needed):
   ```bash
   cp secrets-template.yml secrets-applied.yml
   ```

2. **Fill in actual values** in `secrets-applied.yml`:
   - Replace all `REPLACE_WITH_BASE64_ENCODED_*` placeholders
   - Use `echo -n "your-value" | base64` to encode values
   - Stripe values are already filled in from current deployment

3. **Deploy secrets**:
   ```bash
   kubectl apply -f secrets-applied.yml
   kubectl apply -f gcp-config.yml
   ```

4. **Verify deployment**:
   ```bash
   kubectl get secrets
   kubectl get configmap gcp-config
   ```

## Important Notes

- The `secrets-applied.yml` file is excluded from git to prevent credential leaks
- Stripe webhook secret still needs to be updated with real webhook signing secret
- All other secrets need actual values before deployment

## Migration from Old Files

This consolidated approach replaces these scattered secret files:
- `../auth0-secrets.yml`
- `../api-keys-secret.yml` 
- `../chat-copilot-secret.yml`
- `../gcp-secrets.yml`
- `../transcription-secrets-template.yml`
- `../postgres.yml` (secrets portion)
- `../secrets-template.yml`

You can safely use this new consolidated approach instead of the individual files.