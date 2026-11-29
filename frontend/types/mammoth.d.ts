declare module 'mammoth/mammoth.browser' {
  export interface MammothMessage {
    type: string;
    message: string;
  }

  export interface MammothExtractResult {
    value: string;
    messages: MammothMessage[];
  }

  export interface MammothBrowserModule {
    extractRawText: (input: { arrayBuffer: ArrayBuffer }) => Promise<MammothExtractResult>;
  }

  export const extractRawText: MammothBrowserModule['extractRawText'];
  const mammoth: MammothBrowserModule;
  export default mammoth;
}
