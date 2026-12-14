export type Failure="quota"|"context"|"transient"
// Only a terminal, machine-readable turn failure can authorize one new attempt.
// Tool text, stderr, an idle timer and loss of the RPC connection cannot authorize it.
export function failureOf(line:string):Failure|undefined{
 let e
 try{e=JSON.parse(line)}catch{return}
 if(e?.type!=="turn.failed")return
 const code=String(e.error?.code||"").toLowerCase()
 const reason=String(e.error?.message||"")
 if(/permission|unauthorized|credentials|sign.in|billing|login|access denied/i.test(reason))return
 if(["context_length_exceeded","context_window_exceeded"].includes(code)||/exceeds the context window|ran out of room in the model.s context|context length exceeded/i.test(reason))return "context"
 if(["insufficient_quota","usage_limit_reached"].includes(code)||/you.ve hit your usage limit|usage limit reached/i.test(reason))return "quota"
 if(["rate_limit_exceeded","server_error","temporarily_unavailable","overloaded"].includes(code)||/^(?:unexpected status )?(?:429|502|503)\b|^service temporarily unavailable|^rate limit reached/i.test(reason))return "transient"
}
export function terminalFailure(output:string){
 const lines=output.trim().split(/\r?\n/)
 return failureOf(lines[lines.length-1])
}
