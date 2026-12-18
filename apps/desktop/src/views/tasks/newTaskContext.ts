// Lets any message inside ConversationPage open NewTaskDialog prefilled with that message and the conversation's context.
import { createContext } from "react";

export const NewTaskActionContext = createContext<((text: string) => void) | undefined>(undefined);
