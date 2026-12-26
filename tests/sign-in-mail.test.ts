import test from "node:test";
import assert from "node:assert/strict";
import { createTransport } from "nodemailer";
import { __setTransportForTest, sendMagicLinkEmail } from "../src/auth/email-magic.js";

type Mail={subject:string;html:string;text:string};
test("the sign-in mail speaks the language of the sign-in page",async t=>{
  const sent:Mail[]=[],transport=createTransport({jsonTransport:true});
  t.mock.method(transport,"sendMail",async(mail:unknown)=>{sent.push(mail as Mail);return {};});
  __setTransportForTest(transport);t.after(()=>__setTransportForTest(null));
  const link="https://mcp.studiomeyer.academy/authorize/verify?token=synthetic&lang=";
  for(const locale of ["de","en","es"] as const)await sendMagicLinkEmail("learner@example.com",link+locale,locale);
  assert.deepEqual(sent.map(mail=>mail.subject),["Bei der StudioMeyer Academy anmelden","Sign in to StudioMeyer Academy","Inicia sesión en StudioMeyer Academy"]);
  for(const [index,locale] of ["de","en","es"].entries()){assert.ok(sent[index].html.includes(`<html lang="${locale}">`));assert.ok(sent[index].text.includes(link+locale));assert.doesNotMatch(sent[index].html,/\$\{|undefined/);}
  assert.match(sent[0].text,/10 Minuten/);assert.doesNotMatch(sent[0].html+sent[2].html,/Click|expires in/);
});
