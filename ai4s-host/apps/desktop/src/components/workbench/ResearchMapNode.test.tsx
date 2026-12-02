import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { ResearchMapNode } from "./ResearchMapNode";

it("identifies the selected native session and opens it from its accessible button",async()=>{
  const open=vi.fn();
  const session={runtime:"codex",nativeId:"original-session",title:"Fit residuals",workIds:["work-a","work-b"]};
  render(<ResearchMapNode item={{id:"s",type:"rect",title:session.title,text:"Codex",session,related:true,kindLabel:"Conversation"}} onOpen={open}/>);
  const button=screen.getByRole("button",{name:/Fit residuals/});
  fireEvent.click(button);expect(open).toHaveBeenCalledTimes(1);
  expect(button).toHaveAttribute("data-native-id",session.nativeId);
  expect(button).toHaveAttribute("aria-pressed","true");
  button.focus();await userEvent.keyboard("{Enter}");expect(open).toHaveBeenCalledTimes(2);
});
