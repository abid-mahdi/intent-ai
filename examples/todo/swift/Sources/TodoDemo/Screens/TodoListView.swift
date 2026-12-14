import SwiftUI

public struct TodoListView: View {
    private let todoList: TodoListState
    @State private var title = ""

    public init(todoList: TodoListState) {
        self.todoList = todoList
    }

    public var body: some View {
        VStack {
            HStack {
                TextField("Title", text: $title)
                    .accessibilityIdentifier("titleField")
                Button("Add") {
                    Task { await todoList.add(text: title) }
                }
                .accessibilityIdentifier("addButton")
            }
            if !todoList.message.isEmpty {
                Text(todoList.message)
                    .accessibilityIdentifier("message")
            }
            if todoList.todos.isEmpty {
                Text("No todos yet")
                    .accessibilityIdentifier("emptyText")
                Spacer()
            } else {
                List(Array(todoList.todos.enumerated()), id: \.offset) { item in
                    Text(item.element.title)
                }
                .accessibilityIdentifier("todoList")
            }
        }
        .padding()
    }
}
