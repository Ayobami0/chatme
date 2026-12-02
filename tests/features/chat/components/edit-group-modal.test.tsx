jest.mock("@core/network/api", () => ({ apiClient: { post: jest.fn() } }));
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));
jest.mock("@shared/utils/media-file", () => ({
  prepareImageForUpload: async (image: { uri: string }) => ({
    uri: image.uri,
    contentType: "image/jpeg",
    fileName: "group.jpg",
    sizeBytes: 10,
  }),
}));
jest.mock("expo-image-picker", () => ({ launchImageLibraryAsync: jest.fn() }));
jest.mock("@gorhom/bottom-sheet", () => {
  const { View } = require("react-native");
  const Sheet = ({ children }: { children: React.ReactNode }) => <View>{children}</View>;
  return { __esModule: true, default: Sheet, BottomSheetView: Sheet };
});
jest.mock("@components", () => {
  const { Pressable, Text, TextInput, View } = require("react-native");
  return {
    AppFullScreenModal: ({ children }: { children: React.ReactNode }) => <View>{children}</View>,
    AppText: ({ children }: { children: React.ReactNode }) => <Text>{children}</Text>,
    AppTextField: (props: object) => <TextInput {...props} />,
    AppButton: ({ children, onPress }: { children: React.ReactNode; onPress: () => void }) => (
      <Pressable onPress={onPress} accessibilityRole="button">
        <Text>{children}</Text>
      </Pressable>
    ),
  };
});
jest.mock("@shared/components/svgs/icons", () => ({ SolidAddAPhotoSvg: () => null }));
const mockSetAvatar = jest.fn();
const mockUpdateGroup = jest.fn();
jest.mock("@features/home/query", () => ({
  useSetGroupAvatar: () => ({ mutateAsync: mockSetAvatar, isPending: false }),
  useUpdateGroupConversation: () => ({ mutateAsync: mockUpdateGroup, isPending: false }),
}));
jest.mock("react-native-toast-message", () => ({ __esModule: true, default: { show: jest.fn() } }));

import { act, fireEvent, render, screen } from "@testing-library/react-native";
import * as ImagePicker from "expo-image-picker";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiClient } from "@core/network/api";
import { EditGroupModal } from "@features/chat/components/edit-group-modal";
import { useUploadProgressStore } from "@shared/store/upload-progress";
import { GroupConversationModel } from "@shared/types/models";
import { createUploadTransport } from "../../../mocks/upload-transport";

const pickPhoto = ImagePicker.launchImageLibraryAsync as jest.Mock;
const group = { id: "g1", type: "group", name: "Team", description: null, avatarUrl: null } as GroupConversationModel;

const press = async (element: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => {
    fireEvent.press(element);
    await new Promise((resolve) => setTimeout(resolve, 10)); // let the save and its batched updates settle
  });
const choosePhoto = async (uri: string) => {
  pickPhoto.mockResolvedValueOnce({ canceled: false, assets: [{ uri, mimeType: "image/jpeg", fileSize: 10 }] });
  await press(screen.getByLabelText("Change group photo"));
};
const save = () => press(screen.getByText("Save Changes"));

describe("EditGroupModal group photo retries", () => {
  let transport: ReturnType<typeof createUploadTransport>;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSetAvatar.mockReset().mockResolvedValue(undefined);
    useUploadProgressStore.getState().clear();
    transport = createUploadTransport(apiClient.post as jest.Mock);
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <EditGroupModal isVisible onClose={jest.fn()} conversation={group} />
      </QueryClientProvider>,
    );
  });

  it("retries only completion after a completion failure, with the same upload id", async () => {
    transport.complete.mockRejectedValueOnce(transport.serverError());
    await choosePhoto("file:///team.jpg");

    await save();
    expect(mockSetAvatar).not.toHaveBeenCalled();
    await save();

    expect(transport.authorizations()).toHaveLength(1);
    expect(transport.transfer).toHaveBeenCalledTimes(1);
    expect(transport.completions()).toBe(2);
    const [uploadId] = transport.authorizations();
    expect(mockSetAvatar).toHaveBeenCalledWith({ conversationId: "g1", mediaId: `media-for-${uploadId}` });
    expect(useUploadProgressStore.getState().uploads).toEqual({});
  });

  it("reuses the completed asset when assigning it as the group photo fails", async () => {
    mockSetAvatar.mockRejectedValueOnce(new Error("assign failed"));
    await choosePhoto("file:///team.jpg");

    await save();
    await save();

    expect(transport.authorizations()).toHaveLength(1);
    expect(transport.transfer).toHaveBeenCalledTimes(1);
    expect(transport.completions()).toBe(1);
    expect(mockSetAvatar).toHaveBeenCalledTimes(2);
    expect(mockSetAvatar.mock.calls[1][0].mediaId).toBe(mockSetAvatar.mock.calls[0][0].mediaId);
    expect(useUploadProgressStore.getState().uploads).toEqual({});
  });

  it("starts a new upload when a different photo is chosen after a failure", async () => {
    transport.complete.mockRejectedValueOnce(transport.serverError());
    await choosePhoto("file:///first.jpg");
    await save();

    await choosePhoto("file:///second.jpg");
    await save();

    const [first, second] = transport.authorizations();
    expect(second).not.toBe(first);
    expect(transport.transfer).toHaveBeenCalledTimes(2);
    expect(useUploadProgressStore.getState().uploads).toEqual({});
  });
});
