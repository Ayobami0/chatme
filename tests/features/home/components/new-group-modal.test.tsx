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
jest.mock("expo-image-picker", () => ({
  requestMediaLibraryPermissionsAsync: async () => ({ granted: true }),
  launchImageLibraryAsync: jest.fn(),
}));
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
    AppTextField: ({ placeholder, value, onChangeText }: Record<string, never>) => (
      <TextInput placeholder={placeholder} value={value} onChangeText={onChangeText} />
    ),
    AppButton: ({ children, onPress }: { children: React.ReactNode; onPress: () => void }) => (
      <Pressable onPress={onPress} accessibilityRole="button">
        <Text>{children}</Text>
      </Pressable>
    ),
  };
});
jest.mock("@shared/components/svgs/icons", () => ({
  OutlineCheckSvg: () => null,
  OutlineCheveronLeftSvg: () => null,
  OutlineSearchSvg: () => null,
  SolidAddAPhotoSvg: () => null,
}));
jest.mock("@shared/hooks/use-theme-color", () => ({ useThemeColor: () => "#000" }));
const mockCreateGroup = jest.fn();
jest.mock("@features/home/query", () => ({
  useCreateGroup: () => ({ mutateAsync: mockCreateGroup, isPending: false }),
  useSearchUsers: () => ({ data: undefined, isLoading: false, refetch: jest.fn() }),
}));
jest.mock("@features/home/hooks/use-device-contact-matches", () => ({
  useDeviceContactMatches: () => ({
    contacts: [{ displayName: "Ada", user: { id: "u2", displayName: "Ada" } }],
    status: "ready",
    retry: jest.fn(),
  }),
}));
jest.mock("@features/chat/navigation", () => ({ openConversation: jest.fn() }));
jest.mock("react-native-toast-message", () => ({ __esModule: true, default: { show: jest.fn() } }));

import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import React from "react";
import { apiClient } from "@core/network/api";
import { NewGroupModal } from "@features/home/components/new-group-modal";
import { useUploadProgressStore } from "@shared/store/upload-progress";
import { createUploadTransport } from "../../../mocks/upload-transport";

const pickPhoto = ImagePicker.launchImageLibraryAsync as jest.Mock;

const press = async (element: Parameters<typeof fireEvent.press>[0]) =>
  act(async () => {
    fireEvent.press(element);
    await new Promise((resolve) => setTimeout(resolve, 10)); // let the request and its batched updates settle
  });

/** Selects a participant, names the group and chooses a photo. */
const fillForm = async () => {
  await press(screen.getByLabelText("Ada"));
  await press(screen.getByText("Next (1)"));
  fireEvent.changeText(screen.getByPlaceholderText("Name of group"), "Team");
  pickPhoto.mockResolvedValueOnce({
    canceled: false,
    assets: [{ uri: "file:///team.jpg", mimeType: "image/jpeg", fileSize: 10 }],
  });
  await press(screen.getByLabelText("Add group photo"));
};
const create = () => press(screen.getByText("Create Group"));

describe("NewGroupModal group photo retries", () => {
  let transport: ReturnType<typeof createUploadTransport>;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockCreateGroup.mockReset().mockResolvedValue({ id: "g1", type: "group" });
    useUploadProgressStore.getState().clear();
    transport = createUploadTransport(apiClient.post as jest.Mock);
    await render(
      <QueryClientProvider client={new QueryClient()}>
        <NewGroupModal isVisible onClose={jest.fn()} />
      </QueryClientProvider>,
    );
    await fillForm();
  });

  it("retries only completion after a completion failure, with the same upload id", async () => {
    transport.complete.mockRejectedValueOnce(transport.serverError());

    await create();
    expect(mockCreateGroup).not.toHaveBeenCalled();
    await create();

    expect(transport.authorizations()).toHaveLength(1);
    expect(transport.transfer).toHaveBeenCalledTimes(1);
    expect(transport.completions()).toBe(2);
    const [uploadId] = transport.authorizations();
    expect(mockCreateGroup).toHaveBeenCalledWith(
      expect.objectContaining({ avatarMediaId: `media-for-${uploadId}` }),
    );
    expect(useUploadProgressStore.getState().uploads).toEqual({});
  });

  it("reuses the completed asset when creating the group fails", async () => {
    mockCreateGroup.mockRejectedValueOnce(new Error("create failed"));

    await create();
    await create();

    expect(transport.authorizations()).toHaveLength(1);
    expect(transport.transfer).toHaveBeenCalledTimes(1);
    expect(transport.completions()).toBe(1);
    expect(mockCreateGroup).toHaveBeenCalledTimes(2);
    expect(mockCreateGroup.mock.calls[1][0].avatarMediaId).toBe(mockCreateGroup.mock.calls[0][0].avatarMediaId);
    expect(useUploadProgressStore.getState().uploads).toEqual({});
  });
});
