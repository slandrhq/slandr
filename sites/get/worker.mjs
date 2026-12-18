// The get.slandr.dev Worker (1.0.0): the tag's deploy/get.sh at /, nothing else (sites/get/answer.mjs says what each
// address answers). wrangler bundles the script's bytes in as a Data module (sites/get/wrangler.jsonc's rule), so the
// Worker holds the file as it is at the tag the release run deployed from.
import script from '../../deploy/get.sh'
import { answer } from './answer.mjs'

export default {
  fetch: (request) => answer(request, script),
}
